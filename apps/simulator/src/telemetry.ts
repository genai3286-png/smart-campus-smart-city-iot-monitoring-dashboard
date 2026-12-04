import { randomUUID } from "node:crypto";
import { SCHEMA_VERSION } from "@smart-campus/contracts";
import type { DemoSensor, Metric, TelemetryMessage } from "@smart-campus/contracts";

// A repeatable cycle crosses warning, critical, then returns to normal.
const demoValues: Record<Metric, readonly number[]> = {
  temperature_c: [
    23.4, 23.7, 24.1, 24.6, 24.2, 25.1, 26.3, 28.5, 29.4, 30.7,
    32.4, 33.1, 32.7, 30.3, 28.2, 26.2, 25.5, 24.9, 24.6, 24
  ],
  power_kw: [
    8.1, 8.7, 9.2, 8.4, 10.2, 12.4, 13.6, 15.2, 16.3, 15.8,
    14.6, 12.7, 10.3, 9.8, 9.2, 8.6, 9.4, 10.1, 9.4, 8.5
  ]
};

export function simulateTelemetry(
  sensor: DemoSensor,
  sequence: number,
  timestampMs: number
): TelemetryMessage {
  const values = demoValues[sensor.metric];
  return {
    schemaVersion: SCHEMA_VERSION,
    type: "telemetry",
    messageId: randomUUID(),
    sensorId: sensor.id,
    metric: sensor.metric,
    unit: sensor.unit,
    value: values[(sequence - 1) % values.length],
    timestampMs,
    sequence
  };
}
