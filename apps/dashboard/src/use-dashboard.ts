import { useEffect, useState } from "react";
import { ALERT_LIMIT, SCHEMA_VERSION, TELEMETRY_LIMIT } from "@smart-campus/contracts";
import type { Alert, DashboardEvent, Metric, PersistenceStatus, TelemetryRecord } from "@smart-campus/contracts";

type Connection = "connecting" | "connected" | "reconnecting";
const MAX_PENDING_EVENTS = 256;
const FRESHNESS_MS = 4500;

interface DashboardData {
  readonly telemetry: Readonly<Record<Metric, readonly TelemetryRecord[]>>;
  readonly alerts: Readonly<Record<Metric, readonly Alert[]>>;
  readonly persistence: PersistenceStatus | null | undefined;
  readonly replayedAlerts: number;
  readonly incompleteReplay: boolean;
}

export const initialDashboardData: DashboardData = {
  telemetry: { temperature_c: [], power_kw: [] },
  alerts: { temperature_c: [], power_kw: [] },
  persistence: undefined,
  replayedAlerts: 0,
  incompleteReplay: false
};

function groupByMetric<Item extends { readonly metric: Metric }>(items: readonly Item[]) {
  return {
    temperature_c: items.filter((item) => item.metric === "temperature_c"),
    power_kw: items.filter((item) => item.metric === "power_kw")
  };
}

function retainAlerts(alerts: readonly Alert[]): Alert[] {
  const active = alerts.filter((alert) => alert.status !== "resolved").slice(0, ALERT_LIMIT);
  const history = alerts.filter((alert) => alert.status === "resolved");
  return [...active, ...history.slice(0, ALERT_LIMIT - active.length)];
}

export function applyDashboardEvent(previous: DashboardData, event: DashboardEvent): DashboardData {
  switch (event.type) {
    case "dashboard.snapshot": {
      const telemetry = groupByMetric(event.data.telemetry);
      const replay = event.data.alertReplay;
      const latest = new Map<string, Alert>();
      for (const { data } of replay?.events ?? []) latest.set(data.id, data);
      for (const alert of event.data.alerts) latest.set(alert.id, alert);
      const alerts = groupByMetric([...latest.values()].sort((a, b) => b.updatedAtMs - a.updatedAtMs));
      return {
        telemetry: {
          temperature_c: telemetry.temperature_c.sort((a, b) => a.sequence - b.sequence).slice(-TELEMETRY_LIMIT),
          power_kw: telemetry.power_kw.sort((a, b) => a.sequence - b.sequence).slice(-TELEMETRY_LIMIT)
        },
        alerts: {
          temperature_c: retainAlerts(alerts.temperature_c),
          power_kw: retainAlerts(alerts.power_kw)
        },
        persistence: event.data.persistence ?? null,
        replayedAlerts: replay?.events.length ?? 0,
        incompleteReplay: replay?.complete === false
      };
    }
    case "telemetry.update": {
      const { metric } = event.data;
      const series = previous.telemetry[metric];
      if (event.data.sequence <= (series.at(-1)?.sequence ?? 0)) return previous;
      return {
        ...previous,
        telemetry: {
          ...previous.telemetry,
          [metric]: [...series, event.data].slice(-TELEMETRY_LIMIT)
        }
      };
    }
    case "alert.open":
    case "alert.update":
    case "alert.resolved": {
      const { metric, id } = event.data;
      const series = previous.alerts[metric].filter((alert) => alert.id !== id);
      return {
        ...previous,
        alerts: { ...previous.alerts, [metric]: retainAlerts([event.data, ...series]) }
      };
    }
    case "system.persistence_status":
      return { ...previous, persistence: event.data };
    default:
      return previous;
  }
}

export function useDashboard() {
  const [connection, setConnection] = useState<Connection>("connecting");
  const [sensorStale, setSensorStale] = useState({ temperature_c: false, power_kw: false });
  const [data, setData] = useState(initialDashboardData);

  useEffect(() => {
    const url = new URL("/ws", window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

    let socket: WebSocket | undefined;
    let retryTimer: number | undefined;
    let attempt = 0;
    let lastEventAt = 0;
    let alertCursor: string | undefined;
    const lastReadings = { temperature_c: 0, power_kw: 0 };
    let frame: number | undefined;
    let pending: DashboardEvent[] = [];

    function flush() {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
      const batch = pending;
      pending = [];
      if (batch.length) setData((previous) => batch.reduce(applyDashboardEvent, previous));
    }

    function refreshFreshness(now: number) {
      const temperature_c = lastReadings.temperature_c > 0 && now - lastReadings.temperature_c > FRESHNESS_MS;
      const power_kw = lastReadings.power_kw > 0 && now - lastReadings.power_kw > FRESHNESS_MS;
      setSensorStale((previous) => previous.temperature_c === temperature_c && previous.power_kw === power_kw
        ? previous : { temperature_c, power_kw });
    }

    function connect() {
      const target = new URL(url);
      if (alertCursor) target.searchParams.set("after", alertCursor);
      const current = new WebSocket(target);
      socket = current;
      lastEventAt = Date.now();

      current.onmessage = ({ data: message }: MessageEvent<string>) => {
        let event: DashboardEvent | undefined;
        try {
          event = JSON.parse(message) as DashboardEvent | undefined;
        } catch {
          return;
        }
        if (event?.schemaVersion !== SCHEMA_VERSION) return;

        lastEventAt = Date.now();
        if (event.type === "dashboard.snapshot") {
          attempt = 0;
          alertCursor = event.data.alertReplay?.cursor;
          lastReadings.temperature_c = lastEventAt;
          lastReadings.power_kw = lastEventAt;
          pending = [event];
          flush();
          refreshFreshness(lastEventAt);
          setConnection("connected");
          return;
        }
        if (event.type === "telemetry.update") {
          lastReadings[event.data.metric] = lastEventAt;
          refreshFreshness(lastEventAt);
        }
        if (event.type === "alert.open" || event.type === "alert.update" || event.type === "alert.resolved") {
          alertCursor = event.eventId;
        }
        pending.push(event);
        if (pending.length >= MAX_PENDING_EVENTS) flush();
        else if (frame === undefined) frame = window.requestAnimationFrame(flush);
      };

      current.onerror = () => current.close();
      current.onclose = () => {
        flush();
        socket = undefined;
        setConnection("reconnecting");
        const delay = Math.min(8000, 500 * 2 ** attempt) + Math.random() * 200;
        attempt += 1;
        retryTimer = window.setTimeout(connect, delay);
      };
    }

    connect();
    const watchdog = window.setInterval(() => {
      const now = Date.now();
      if (now - lastEventAt > 8000) socket?.close();
      refreshFreshness(now);
    }, 1000);

    return () => {
      window.clearInterval(watchdog);
      window.clearTimeout(retryTimer);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      if (socket) {
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
      }
    };
  }, []);

  return { ...data, connection, sensorStale, telemetryStale: sensorStale.temperature_c && sensorStale.power_kw };
}
