import { useEffect, useState } from "react";
import { ALERT_LIMIT, SCHEMA_VERSION, TELEMETRY_LIMIT } from "@smart-campus/contracts";
import type { Alert, DashboardEvent, Metric, TelemetryRecord } from "@smart-campus/contracts";

type Connection = "connecting" | "connected" | "reconnecting";

interface DashboardData {
  readonly telemetry: Readonly<Record<Metric, readonly TelemetryRecord[]>>;
  readonly alerts: Readonly<Record<Metric, readonly Alert[]>>;
}

function groupByMetric<Item extends { readonly metric: Metric }>(items: readonly Item[]) {
  return {
    temperature_c: items.filter((item) => item.metric === "temperature_c"),
    power_kw: items.filter((item) => item.metric === "power_kw")
  };
}

function applyEvent(previous: DashboardData, event: DashboardEvent): DashboardData {
  switch (event.type) {
    case "dashboard.snapshot": {
      const telemetry = groupByMetric(event.data.telemetry);
      const alerts = groupByMetric(event.data.alerts);
      return {
        telemetry: {
          temperature_c: telemetry.temperature_c.slice(-TELEMETRY_LIMIT),
          power_kw: telemetry.power_kw.slice(-TELEMETRY_LIMIT)
        },
        alerts: {
          temperature_c: alerts.temperature_c.slice(0, ALERT_LIMIT),
          power_kw: alerts.power_kw.slice(0, ALERT_LIMIT)
        }
      };
    }
    case "telemetry.update": {
      const { metric } = event.data;
      return {
        ...previous,
        telemetry: {
          ...previous.telemetry,
          [metric]: [...previous.telemetry[metric], event.data].slice(-TELEMETRY_LIMIT)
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
        alerts: { ...previous.alerts, [metric]: [event.data, ...series].slice(0, ALERT_LIMIT) }
      };
    }
    default:
      return previous;
  }
}

export function useDashboard() {
  const [connection, setConnection] = useState<Connection>("connecting");
  const [data, setData] = useState<DashboardData>({
    telemetry: { temperature_c: [], power_kw: [] },
    alerts: { temperature_c: [], power_kw: [] }
  });

  useEffect(() => {
    const url = new URL("/ws", window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

    let socket: WebSocket | undefined;
    let retryTimer: number | undefined;
    let attempt = 0;
    let lastEventAt = 0;

    function connect() {
      const current = new WebSocket(url);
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
          setConnection("connected");
        }
        const dashboardEvent = event;
        setData((previous) => applyEvent(previous, dashboardEvent));
      };

      current.onerror = () => current.close();
      current.onclose = () => {
        socket = undefined;
        setConnection("reconnecting");
        const delay = Math.min(8000, 500 * 2 ** attempt) + Math.random() * 200;
        attempt += 1;
        retryTimer = window.setTimeout(connect, delay);
      };
    }

    connect();
    const watchdog = window.setInterval(() => {
      if (Date.now() - lastEventAt > 6000) socket?.close();
    }, 1000);

    return () => {
      window.clearInterval(watchdog);
      window.clearTimeout(retryTimer);
      if (socket) {
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        socket.close();
      }
    };
  }, []);

  return { ...data, connection };
}
