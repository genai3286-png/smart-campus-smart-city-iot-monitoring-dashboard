import { randomUUID } from "node:crypto";
import {
  ALERT_LIMIT, SCHEMA_VERSION, SERVER_ROOM_SENSOR, TELEMETRY_LIMIT
} from "@smart-campus/contracts";
import type {
  Alert, AlertSeverity, DashboardEvent, DashboardSnapshotEvent,
  RealtimeEvent, TelemetryMessage, TelemetryRecord
} from "@smart-campus/contracts";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const telemetryFields = [
  "schemaVersion", "type", "messageId", "sensorId", "metric",
  "unit", "value", "timestampMs", "sequence"
];

type TemperatureMessage = TelemetryMessage<"temperature_c">;
type TemperatureRecord = TelemetryRecord<"temperature_c">;
type TemperatureAlert = Alert<"temperature_c">;

type IngestResult =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly reason: "schema_validation_failed" | "duplicate_message" | "out_of_order" };

function isTemperatureMessage(input: unknown): input is TemperatureMessage {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return false;

  const point = input as Record<string, unknown>;
  return Object.keys(point).length === telemetryFields.length
    && telemetryFields.every((field) => Object.hasOwn(point, field))
    && point.schemaVersion === SCHEMA_VERSION
    && point.type === "telemetry"
    && typeof point.messageId === "string" && uuidPattern.test(point.messageId)
    && point.sensorId === SERVER_ROOM_SENSOR.id
    && point.metric === SERVER_ROOM_SENSOR.metric
    && point.unit === SERVER_ROOM_SENSOR.unit
    && typeof point.value === "number" && point.value >= -40 && point.value <= 100
    && typeof point.timestampMs === "number" && Number.isSafeInteger(point.timestampMs)
    && point.timestampMs > 0 && point.timestampMs <= 8_640_000_000_000_000
    && typeof point.sequence === "number" && Number.isSafeInteger(point.sequence)
    && point.sequence > 0 && point.sequence < Number.MAX_SAFE_INTEGER;
}

function realtimeEvent<Type extends string, Data>(
  type: Type,
  data: Data,
  occurredAtMs: number
): RealtimeEvent<Type, Data> {
  return { schemaVersion: SCHEMA_VERSION, eventId: randomUUID(), type, occurredAtMs, data };
}

export class TemperatureMonitor {
  private readonly telemetry: TemperatureRecord[] = [];
  private readonly alerts: TemperatureAlert[] = [];
  private lastAlertBroadcastAtMs = 0;

  constructor(private readonly broadcast: (event: DashboardEvent) => void) {}

  get nextSequence(): number {
    return (this.telemetry.at(-1)?.sequence ?? 0) + 1;
  }

  snapshot(): DashboardSnapshotEvent {
    return realtimeEvent("dashboard.snapshot", {
      telemetry: [...this.telemetry],
      alerts: [...this.alerts]
    }, Date.now());
  }

  ingest(input: unknown): IngestResult {
    if (!isTemperatureMessage(input)) {
      return { accepted: false, reason: "schema_validation_failed" };
    }

    if (this.telemetry.some((point) => point.messageId === input.messageId)) {
      return { accepted: false, reason: "duplicate_message" };
    }

    if (input.sequence < this.nextSequence) {
      return { accepted: false, reason: "out_of_order" };
    }

    const receivedAtMs = Date.now();
    const point: TemperatureRecord = {
      ...input,
      receivedAtMs,
      quality: Math.abs(receivedAtMs - input.timestampMs) > 30_000 ? "suspect" : "good",
      isOutOfOrder: false
    };
    this.telemetry.push(point);
    if (this.telemetry.length > TELEMETRY_LIMIT) this.telemetry.shift();

    this.broadcast(realtimeEvent("telemetry.update", point, receivedAtMs));
    this.evaluateThreshold(point);
    return { accepted: true };
  }

  private evaluateThreshold(point: TemperatureRecord): void {
    const { value, receivedAtMs: now } = point;
    let severity: AlertSeverity | undefined;
    if (value >= SERVER_ROOM_SENSOR.criticalCelsius) severity = "critical";
    else if (value >= SERVER_ROOM_SENSOR.warningCelsius) severity = "warning";

    const active = this.alerts[0]?.status === "open" ? this.alerts[0] : undefined;
    if (active && active.severity === severity) {
      const updated = {
        ...active,
        latestValue: value,
        occurrences: active.occurrences + 1,
        updatedAtMs: now
      };
      this.alerts[0] = updated;
      if (now - this.lastAlertBroadcastAtMs >= 5000) {
        this.lastAlertBroadcastAtMs = now;
        this.broadcast(realtimeEvent("alert.update", updated, now));
      }
      return;
    }

    if (active) {
      const resolved: TemperatureAlert = {
        ...active, status: "resolved", updatedAtMs: now, resolvedAtMs: now
      };
      this.alerts[0] = resolved;
      this.broadcast(realtimeEvent("alert.resolved", resolved, now));
    }
    if (!severity) return;

    const critical = severity === "critical";
    const rule = critical ? "threshold_critical" : "threshold_warning";
    const threshold = critical ? SERVER_ROOM_SENSOR.criticalCelsius : SERVER_ROOM_SENSOR.warningCelsius;
    const alert: TemperatureAlert = {
      id: randomUUID(),
      dedupeKey: `${point.sensorId}:${point.metric}:${rule}`,
      sensorId: point.sensorId,
      metric: point.metric,
      severity,
      rule,
      status: "open",
      openedAtMs: now,
      updatedAtMs: now,
      latestValue: value,
      occurrences: 1,
      message: `Nhiệt độ đạt ngưỡng ${threshold} °C`
    };
    this.alerts.unshift(alert);
    if (this.alerts.length > ALERT_LIMIT) this.alerts.pop();
    this.lastAlertBroadcastAtMs = now;
    this.broadcast(realtimeEvent("alert.open", alert, now));
  }
}
