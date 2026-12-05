import { randomUUID } from "node:crypto";
import { SCHEMA_VERSION } from "@smart-campus/contracts";
import type { DemoSensor, Metric, TelemetryMessage } from "@smart-campus/contracts";

// Each cycle includes a below-threshold spike before the higher readings.
const demoValues: Record<Metric, readonly number[]> = {
  temperature_c: [
    23.4, 23.5, 23.6, 23.5, 23.4, 26.1, 23.7, 28.5, 29.4, 30.7,
    32.4, 33.1, 32.7, 30.3, 28.2, 23.8, 23.6, 23.5, 23.4, 23.6
  ],
  power_kw: [
    8.1, 8.2, 8, 8.1, 8.2, 10.8, 8.6, 12.4, 15.2, 15.8,
    14.6, 12.7, 10.3, 9.8, 9.2, 8.4, 8.3, 8, 8.2, 8.1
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
