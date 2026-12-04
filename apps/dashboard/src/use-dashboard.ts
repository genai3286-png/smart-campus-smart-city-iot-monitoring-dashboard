import { useEffect, useState } from "react";
import { ALERT_LIMIT, SCHEMA_VERSION, TELEMETRY_LIMIT } from "@smart-campus/contracts";
import type { Alert, DashboardEvent, TelemetryRecord } from "@smart-campus/contracts";

type Connection = "connecting" | "connected" | "reconnecting";

interface DashboardData {
  readonly telemetry: readonly TelemetryRecord[];
  readonly alerts: readonly Alert[];
}

function applyEvent(previous: DashboardData, event: DashboardEvent): DashboardData {
  switch (event.type) {
    case "dashboard.snapshot":
      return {
        telemetry: event.data.telemetry.slice(-TELEMETRY_LIMIT),
        alerts: event.data.alerts.slice(0, ALERT_LIMIT)
      };
    case "telemetry.update":
      return {
        ...previous,
        telemetry: [...previous.telemetry, event.data].slice(-TELEMETRY_LIMIT)
      };
    case "alert.open":
    case "alert.update":
    case "alert.resolved":
      return {
        ...previous,
        alerts: [event.data, ...previous.alerts.filter((alert) => alert.id !== event.data.id)].slice(0, ALERT_LIMIT)
      };
    default:
      return previous;
  }
}

export function useDashboard() {
  const [connection, setConnection] = useState<Connection>("connecting");
  const [data, setData] = useState<DashboardData>({ telemetry: [], alerts: [] });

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
