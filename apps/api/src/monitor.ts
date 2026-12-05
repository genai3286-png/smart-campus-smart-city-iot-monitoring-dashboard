import { randomUUID } from "node:crypto";
import {
  ALERT_LIMIT, DEMO_SENSORS, SCHEMA_VERSION, TELEMETRY_LIMIT
} from "@smart-campus/contracts";
import type {
  Alert, DashboardEvent, DashboardSnapshotEvent, DemoSensor,
  RealtimeEvent, TelemetryMessage, TelemetryRecord
} from "@smart-campus/contracts";
import { AnomalyWindow } from "./anomaly-window.js";

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECOVERY_MS = 2000;
const telemetryFields = [
  "schemaVersion", "type", "messageId", "sensorId", "metric",
  "unit", "value", "timestampMs", "sequence"
];

interface SensorStream {
  readonly sensor: DemoSensor;
  readonly telemetry: TelemetryRecord[];
  readonly anomalyWindow: AnomalyWindow;
  readonly activeAlerts: Map<AlertKind, {
    readonly alert: Alert;
    readonly lastBroadcastAtMs: number;
    readonly recoverySinceMs?: number;
  }>;
  readonly resolvedAlerts: Alert[];
}

type AlertKind = "threshold" | "anomaly";
type AlertCondition = Pick<Alert, "rule" | "severity" | "message">;
type AlertEvent = Extract<DashboardEvent, { type: "alert.open" | "alert.update" | "alert.resolved" }>;

interface AlertChanges {
  readonly alerts: Alert[];
  readonly events: AlertEvent[];
}

export interface TelemetryBatch {
  readonly telemetry: TelemetryRecord;
  readonly alerts: readonly Alert[];
}

type Rejected = {
  readonly accepted: false;
  readonly reason: "schema_validation_failed" | "duplicate_message" | "out_of_order";
};

export type IngestResult = { readonly accepted: true } | Rejected;

export interface PreparedIngest {
  readonly accepted: true;
  readonly batch: TelemetryBatch;
  commit(): void;
}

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
      sensor.id, {
        sensor,
        telemetry: [],
        anomalyWindow: new AnomalyWindow(sensor.minAnomalyDeviation),
        activeAlerts: new Map(),
        resolvedAlerts: []
      }
    ])
  );

  constructor(
    private readonly broadcast: (event: DashboardEvent) => void,
    private readonly now: () => number = Date.now
  ) {}

  nextSequence(sensorId: DemoSensor["id"]): number {
    return (this.streams.get(sensorId)?.telemetry.at(-1)?.sequence ?? 0) + 1;
  }

  restore(history: DashboardSnapshotEvent["data"]): void {
    for (const stream of this.streams.values()) {
      const telemetry = history.telemetry.filter((point) => point.sensorId === stream.sensor.id)
        .sort((a, b) => a.sequence - b.sequence);
      for (const point of telemetry.slice(-TELEMETRY_LIMIT)) {
        stream.telemetry.push(point);
        if (point.quality === "good") stream.anomalyWindow.observe(point.value, point.receivedAtMs);
      }

      const alerts = history.alerts.filter((alert) => alert.sensorId === stream.sensor.id)
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      for (const alert of alerts) {
        if (alert.status === "resolved") {
          stream.resolvedAlerts.push(alert);
          continue;
        }
        const kind = alert.rule === "statistical_anomaly" ? "anomaly" : "threshold";
        if (!stream.activeAlerts.has(kind)) {
          stream.activeAlerts.set(kind, { alert, lastBroadcastAtMs: alert.updatedAtMs });
        }
      }
    }
  }

  snapshot(): DashboardSnapshotEvent {
    const streams = [...this.streams.values()];
    const telemetry = streams.flatMap((stream) => stream.telemetry)
      .sort((a, b) => a.receivedAtMs - b.receivedAtMs);
    const alerts = streams.flatMap(({ activeAlerts, resolvedAlerts }) => {
      const active = [...activeAlerts.values()].map(({ alert }) => alert);
      return [...active, ...resolvedAlerts.slice(0, ALERT_LIMIT - active.length)];
    }).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    return realtimeEvent("dashboard.snapshot", { telemetry, alerts }, this.now());
  }

  ingest(input: unknown): IngestResult {
    const prepared = this.prepare(input);
    if (!prepared.accepted) return prepared;
    prepared.commit();
    return { accepted: true };
  }

  // The caller commits this state only once the durable queue has accepted the batch.
  prepare(input: unknown): PreparedIngest | Rejected {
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

    const next: SensorStream = {
      ...stream,
      telemetry: [...stream.telemetry],
      anomalyWindow: stream.anomalyWindow.copy(),
      activeAlerts: new Map(stream.activeAlerts),
      resolvedAlerts: [...stream.resolvedAlerts]
    };
    const receivedAtMs = this.now();
    const quality = Math.abs(receivedAtMs - input.timestampMs) > 30_000 ? "suspect" : "good";
    const anomaly = quality === "good" ? next.anomalyWindow.observe(input.value, receivedAtMs) : undefined;
    const point: TelemetryRecord = {
      ...input,
      messageId,
      receivedAtMs,
      quality,
      isOutOfOrder: false,
      ...(anomaly && { anomaly })
    };
    next.telemetry.push(point);
    if (next.telemetry.length > TELEMETRY_LIMIT) next.telemetry.shift();

    const changes: AlertChanges = { alerts: [], events: [] };
    this.evaluateRules(next, point, changes);
    return {
      accepted: true,
      batch: { telemetry: point, alerts: changes.alerts },
      commit: () => {
        this.streams.set(stream.sensor.id, next);
        this.broadcast(realtimeEvent("telemetry.update", point, receivedAtMs));
        for (const event of changes.events) this.broadcast(event);
      }
    };
  }

  private evaluateRules(stream: SensorStream, point: TelemetryRecord, changes: AlertChanges): void {
    const { sensor } = stream;
    const critical = point.value >= sensor.criticalAbove;
    const threshold = critical ? sensor.criticalAbove : sensor.warningAbove;
    this.updateAlert(stream, "threshold", point, changes, point.value >= threshold ? {
      rule: critical ? "threshold_critical" : "threshold_warning",
      severity: critical ? "critical" : "warning",
      message: `${sensor.label} đạt ngưỡng ${threshold} ${sensor.unitLabel}`
    } : undefined);

    if (point.quality === "good") {
      this.updateAlert(stream, "anomaly", point, changes, point.anomaly ? {
        rule: "statistical_anomaly",
        severity: "warning",
        message: `${sensor.label} lệch khỏi các mẫu gần đây`
      } : undefined);
    }
  }

  private updateAlert(
    stream: SensorStream,
    kind: AlertKind,
    point: TelemetryRecord,
    changes: AlertChanges,
    condition?: AlertCondition
  ): void {
    const { activeAlerts, resolvedAlerts } = stream;
    const { value, receivedAtMs: now } = point;
    const current = activeAlerts.get(kind);
    if (current && current.alert.rule === condition?.rule) {
      const updated = {
        ...current.alert,
        latestValue: value,
        occurrences: current.alert.occurrences + 1,
        updatedAtMs: now
      };
      const shouldBroadcast = now - current.lastBroadcastAtMs >= 5000;
      activeAlerts.set(kind, { alert: updated, lastBroadcastAtMs: shouldBroadcast ? now : current.lastBroadcastAtMs });
      changes.alerts.push(updated);
      if (shouldBroadcast) {
        changes.events.push(realtimeEvent("alert.update", updated, now));
      }
      return;
    }

    if (current) {
      const escalating = current.alert.severity === "warning" && condition?.severity === "critical";
      if (!escalating) {
        const recoverySinceMs = current.recoverySinceMs ?? now;
        if (now - recoverySinceMs < RECOVERY_MS) {
          activeAlerts.set(kind, { ...current, recoverySinceMs });
          return;
        }
      }
      const resolved: Alert = {
        ...current.alert, status: "resolved", updatedAtMs: now, resolvedAtMs: now
      };
      activeAlerts.delete(kind);
      resolvedAlerts.unshift(resolved);
      if (resolvedAlerts.length > ALERT_LIMIT) resolvedAlerts.pop();
      changes.alerts.push(resolved);
      changes.events.push(realtimeEvent("alert.resolved", resolved, now));
    }
    if (!condition) return;

    const alert: Alert = {
      ...condition,
      id: randomUUID(),
      dedupeKey: `${point.sensorId}:${point.metric}:${condition.rule}`,
      sensorId: point.sensorId,
      metric: point.metric,
      status: "open",
      openedAtMs: now,
      updatedAtMs: now,
      latestValue: value,
      occurrences: 1
    };
    activeAlerts.set(kind, { alert, lastBroadcastAtMs: now });
    changes.alerts.push(alert);
    changes.events.push(realtimeEvent("alert.open", alert, now));
  }
}
