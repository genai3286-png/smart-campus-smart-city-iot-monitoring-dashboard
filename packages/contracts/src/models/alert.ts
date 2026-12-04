import type { EpochMilliseconds, UUID } from "./common.js";
import type { Metric, SensorId } from "./sensor.js";

export type AlertRule =
  | "threshold_warning"
  | "threshold_critical"
  | "statistical_anomaly"
  | "no_data";

export type AlertSeverity = "warning" | "critical";
export type AlertStatus = "open" | "acknowledged" | "resolved";

/**
 * A dedupe key is stable for the lifetime of a currently active condition:
 * `${sensorId}:${metric}:${rule}`.
 */
export interface Alert<M extends Metric = Metric> {
  readonly id: UUID;
  readonly dedupeKey: string;
  readonly sensorId: SensorId;
  readonly metric: M;
  readonly rule: AlertRule;
  readonly severity: AlertSeverity;
  readonly status: AlertStatus;
  readonly openedAtMs: EpochMilliseconds;
  readonly updatedAtMs: EpochMilliseconds;
  readonly resolvedAtMs?: EpochMilliseconds;
  readonly latestValue?: number;
  readonly occurrences: number;
  readonly message: string;
}

export interface AcknowledgeAlertInput {
  readonly acknowledgedBy: string;
  readonly acknowledgedAtMs: EpochMilliseconds;
  readonly note?: string;
}

export interface AlertSummary {
  readonly openWarningCount: number;
  readonly openCriticalCount: number;
  readonly latestAlertAtMs?: EpochMilliseconds;
}
