import type { EpochMilliseconds } from "./common.js";

export const METRIC = {
  TEMPERATURE_C: "temperature_c",
  POWER_KW: "power_kw"
} as const;

export type Metric = (typeof METRIC)[keyof typeof METRIC];

export type MetricUnitByMetric = {
  readonly temperature_c: "celsius";
  readonly power_kw: "kilowatt";
};

export type SensorId = string;

export type SensorStatus = "online" | "offline" | "maintenance" | "retired";

export interface ThresholdPolicy {
  /** A warning is raised at or above this value. */
  readonly warningAbove: number;
  /** A critical alert is raised at or above this value. */
  readonly criticalAbove: number;
  /** Number of accepted points retained for anomaly detection. */
  readonly windowSize: number;
  /** Maximum time spanned by one analysis window. */
  readonly windowDurationMs: number;
}

export interface Sensor<M extends Metric = Metric> {
  readonly id: SensorId;
  /** Stable identifier of the physical device or simulator stream. */
  readonly externalId: string;
  readonly name: string;
  readonly location: string;
  readonly metric: M;
  readonly unit: MetricUnitByMetric[M];
  readonly status: SensorStatus;
  readonly thresholds: ThresholdPolicy;
  readonly lastSeenAtMs?: EpochMilliseconds;
  readonly createdAtMs: EpochMilliseconds;
  readonly updatedAtMs: EpochMilliseconds;
}

export type TemperatureSensor = Sensor<"temperature_c">;
export type PowerSensor = Sensor<"power_kw">;

/** Input used when an operator registers a sensor. Server fields are omitted. */
export interface RegisterSensorInput<M extends Metric = Metric> {
  readonly externalId: string;
  readonly name: string;
  readonly location: string;
  readonly metric: M;
  readonly unit: MetricUnitByMetric[M];
  readonly thresholds: ThresholdPolicy;
}
