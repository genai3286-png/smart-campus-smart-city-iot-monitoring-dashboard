import type {
  DataQuality,
  EpochMilliseconds,
  SchemaVersion,
  SequenceNumber,
  UUID
} from "./common.js";
import type { Metric, MetricUnitByMetric, SensorId } from "./sensor.js";

export type TelemetryType = "telemetry";

/**
 * Payload accepted from a sensor or simulator. It represents producer time,
 * never server receipt time.
 */
export interface TelemetryMessage<M extends Metric = Metric> {
  readonly schemaVersion: SchemaVersion;
  readonly type: TelemetryType;
  readonly messageId: UUID;
  readonly sensorId: SensorId;
  readonly metric: M;
  readonly value: number;
  readonly unit: MetricUnitByMetric[M];
  readonly timestampMs: EpochMilliseconds;
  readonly sequence: SequenceNumber;
}

/** Statistics from the earlier trusted points used to flag a reading. */
export interface TelemetryAnomaly {
  readonly sampleCount: number;
  readonly mean: number;
  readonly standardDeviation: number;
}

/** An accepted point enriched by the ingestion and rules pipeline. */
export interface TelemetryRecord<M extends Metric = Metric>
  extends TelemetryMessage<M> {
  readonly receivedAtMs: EpochMilliseconds;
  readonly quality: DataQuality;
  readonly isOutOfOrder: boolean;
  readonly anomaly?: TelemetryAnomaly;
}

export type TelemetryRejectionReason =
  | "invalid_json"
  | "schema_validation_failed"
  | "unknown_sensor"
  | "unsupported_metric"
  | "invalid_value"
  | "timestamp_out_of_range"
  | "duplicate_message";

/** Safe audit record for rejected input. The raw payload is deliberately excluded. */
export interface TelemetryRejection {
  readonly receivedAtMs: EpochMilliseconds;
  readonly reason: TelemetryRejectionReason;
  readonly source?: string;
  readonly messageId?: UUID;
  readonly sensorId?: SensorId;
}

export interface TelemetrySeries<M extends Metric = Metric> {
  readonly sensorId: SensorId;
  readonly metric: M;
  readonly unit: MetricUnitByMetric[M];
  readonly points: readonly TelemetryRecord<M>[];
}
