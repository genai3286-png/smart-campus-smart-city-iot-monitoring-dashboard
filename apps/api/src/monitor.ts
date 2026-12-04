import { randomUUID } from "node:crypto";
import {
  ALERT_LIMIT, DEMO_SENSORS, SCHEMA_VERSION, TELEMETRY_LIMIT
} from "@smart-campus/contracts";
import type {
  Alert, AlertSeverity, DashboardEvent, DashboardSnapshotEvent, DemoSensor,
  RealtimeEvent, TelemetryMessage, TelemetryRecord
} from "@smart-campus/contracts";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const telemetryFields = [
  "schemaVersion", "type", "messageId", "sensorId", "metric",
  "unit", "value", "timestampMs", "sequence"
];

interface SensorStream {
  readonly sensor: DemoSensor;
  readonly telemetry: TelemetryRecord[];
  readonly alerts: Alert[];
  lastAlertBroadcastAtMs: number;
}

type IngestResult =
  | { readonly accepted: true }
  | { readonly accepted: false; readonly reason: "schema_validation_failed" | "duplicate_message" | "out_of_order" };

function hasTelemetryShape(input: unknown): input is TelemetryMessage {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return false;

  const point = input as Record<string, unknown>;
  return Object.keys(point).length === telemetryFields.length
    && telemetryFields.every((field) => Object.hasOwn(point, field))
    && point.schemaVersion === SCHEMA_VERSION
    && point.type === "telemetry"
    && typeof point.messageId === "string" && uuidPattern.test(point.messageId)
    && typeof point.sensorId === "string"
    && (point.metric === "temperature_c" || point.metric === "power_kw")
    && (point.unit === "celsius" || point.unit === "kilowatt")
    && typeof point.value === "number" && Number.isFinite(point.value)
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

export class TelemetryMonitor {
  private readonly streams = new Map<string, SensorStream>(
    Object.values(DEMO_SENSORS).map((sensor) => [
      sensor.id, { sensor, telemetry: [], alerts: [], lastAlertBroadcastAtMs: 0 }
    ])
  );

  constructor(private readonly broadcast: (event: DashboardEvent) => void) {}

  nextSequence(sensorId: DemoSensor["id"]): number {
    return (this.streams.get(sensorId)?.telemetry.at(-1)?.sequence ?? 0) + 1;
  }

  snapshot(): DashboardSnapshotEvent {
    const streams = [...this.streams.values()];
    const telemetry = streams.flatMap((stream) => stream.telemetry)
      .sort((a, b) => a.receivedAtMs - b.receivedAtMs);
    const alerts = streams.flatMap((stream) => stream.alerts)
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return realtimeEvent("dashboard.snapshot", { telemetry, alerts }, Date.now());
  }

  ingest(input: unknown): IngestResult {
    if (!hasTelemetryShape(input)) {
      return { accepted: false, reason: "schema_validation_failed" };
    }

    const stream = this.streams.get(input.sensorId);
    if (!stream || input.metric !== stream.sensor.metric || input.unit !== stream.sensor.unit
      || input.value < stream.sensor.minValue || input.value > stream.sensor.maxValue) {
      return { accepted: false, reason: "schema_validation_failed" };
    }

    const messageId = input.messageId.toLowerCase();
    for (const { telemetry } of this.streams.values()) {
      if (telemetry.some((point) => point.messageId === messageId)) {
        return { accepted: false, reason: "duplicate_message" };
      }
    }

    if (input.sequence < this.nextSequence(stream.sensor.id)) {
      return { accepted: false, reason: "out_of_order" };
    }

    const receivedAtMs = Date.now();
    const point: TelemetryRecord = {
      ...input,
      messageId,
      receivedAtMs,
      quality: Math.abs(receivedAtMs - input.timestampMs) > 30_000 ? "suspect" : "good",
      isOutOfOrder: false
    };
    stream.telemetry.push(point);
    if (stream.telemetry.length > TELEMETRY_LIMIT) stream.telemetry.shift();

    this.broadcast(realtimeEvent("telemetry.update", point, receivedAtMs));
    this.evaluateThreshold(stream, point);
    return { accepted: true };
  }

  private evaluateThreshold(stream: SensorStream, point: TelemetryRecord): void {
    const { sensor, alerts } = stream;
    const { value, receivedAtMs: now } = point;
    let severity: AlertSeverity | undefined;
    if (value >= sensor.criticalAbove) severity = "critical";
    else if (value >= sensor.warningAbove) severity = "warning";

    const active = alerts[0]?.status === "open" ? alerts[0] : undefined;
    if (active && active.severity === severity) {
      const updated = {
        ...active,
        latestValue: value,
        occurrences: active.occurrences + 1,
        updatedAtMs: now
      };
      alerts[0] = updated;
      if (now - stream.lastAlertBroadcastAtMs >= 5000) {
        stream.lastAlertBroadcastAtMs = now;
        this.broadcast(realtimeEvent("alert.update", updated, now));
      }
      return;
    }

    if (active) {
      const resolved: Alert = {
        ...active, status: "resolved", updatedAtMs: now, resolvedAtMs: now
      };
      alerts[0] = resolved;
      this.broadcast(realtimeEvent("alert.resolved", resolved, now));
    }
    if (!severity) return;

    const critical = severity === "critical";
    const rule = critical ? "threshold_critical" : "threshold_warning";
    const threshold = critical ? sensor.criticalAbove : sensor.warningAbove;
    const alert: Alert = {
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
      message: `${sensor.label} đạt ngưỡng ${threshold} ${sensor.unitLabel}`
    };
    alerts.unshift(alert);
    if (alerts.length > ALERT_LIMIT) alerts.pop();
    stream.lastAlertBroadcastAtMs = now;
    this.broadcast(realtimeEvent("alert.open", alert, now));
  }
}
