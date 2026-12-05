import type { Metric, MetricUnitByMetric } from "./models/sensor.js";

interface DemoSensorConfig<M extends Metric> {
  readonly id: string;
  readonly label: string;
  readonly location: string;
  readonly metric: M;
  readonly unit: MetricUnitByMetric[M];
  readonly unitLabel: string;
  readonly warningAbove: number;
  readonly criticalAbove: number;
  readonly minValue: number;
  readonly maxValue: number;
  readonly minAnomalyDeviation: number;
}

export const DEMO_SENSORS = {
  temperature_c: {
    id: "srv-room-01-temp",
    label: "Nhiệt độ",
    location: "Phòng máy chủ · Tòa A",
    metric: "temperature_c",
    unit: "celsius",
    unitLabel: "°C",
    warningAbove: 28,
    criticalAbove: 32,
    minValue: -40,
    maxValue: 100,
    minAnomalyDeviation: 0.5
  },
  power_kw: {
    id: "building-a-main-power",
    label: "Công suất điện",
    location: "Tủ điện chính · Tòa A",
    metric: "power_kw",
    unit: "kilowatt",
    unitLabel: "kW",
    warningAbove: 12,
    criticalAbove: 15,
    minValue: 0,
    maxValue: 1000,
    minAnomalyDeviation: 0.5
  }
} as const satisfies { [M in Metric]: DemoSensorConfig<M> };

export type DemoSensor = (typeof DEMO_SENSORS)[Metric];

export const TELEMETRY_LIMIT = 60;
export const ALERT_LIMIT = 8;
