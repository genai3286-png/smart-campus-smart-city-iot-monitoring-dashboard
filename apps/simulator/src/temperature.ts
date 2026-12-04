import { randomUUID } from "node:crypto";
import { SCHEMA_VERSION, SERVER_ROOM_SENSOR } from "@smart-campus/contracts";
import type { TelemetryMessage } from "@smart-campus/contracts";

// A repeatable cycle crosses warning, critical, then returns to normal.
const temperatures = [
  23.4, 23.7, 24.1, 24.6, 24.2, 25.1, 26.3, 28.5, 29.4, 30.7,
  32.4, 33.1, 32.7, 30.3, 28.2, 26.2, 25.5, 24.9, 24.6, 24
];

export function simulateTemperature(
  sequence: number,
  timestampMs: number
): TelemetryMessage<"temperature_c"> {
  return {
    schemaVersion: SCHEMA_VERSION,
    type: "telemetry",
    messageId: randomUUID(),
    sensorId: SERVER_ROOM_SENSOR.id,
    metric: SERVER_ROOM_SENSOR.metric,
    unit: SERVER_ROOM_SENSOR.unit,
    value: temperatures[(sequence - 1) % temperatures.length],
    timestampMs,
    sequence
  };
}
