import { DEMO_SENSORS } from "@smart-campus/contracts";
import type { DemoSensor, TelemetryMessage } from "@smart-campus/contracts";
import { simulateTelemetry } from "./telemetry.js";

const scenarios = ["mixed", "normal", "high", "disconnect", "noise"] as const;
type Scenario = (typeof scenarios)[number];
type Submit = (point: unknown) => Promise<{ readonly accepted: boolean; readonly reason?: string }>;

export function parseScenario(value: string | undefined): Scenario {
  if (!value) return "mixed";
  const scenario = scenarios.find((item) => item === value);
  if (!scenario) throw new Error(`SIMULATOR_SCENARIO must be one of ${scenarios.join(", ")}`);
  return scenario;
}

export class DemoSimulator {
  private tickNumber = 0;
  private readonly pending = new Map<string, TelemetryMessage[]>();

  constructor(readonly scenario: Scenario) {}

  async tick(now: number, nextSequence: (id: DemoSensor["id"]) => number, submit: Submit): Promise<void> {
    const step = this.tickNumber++;
    for (const sensor of Object.values(DEMO_SENSORS)) {
      const sequence = nextSequence(sensor.id);
      const queue = (this.pending.get(sensor.id) ?? []).filter((point) => point.sequence >= sequence);
      this.pending.set(sensor.id, queue);

      const sample = simulateTelemetry(sensor, (queue.at(-1)?.sequence ?? sequence - 1) + 1, now);
      const normal = sensor.metric === "temperature_c" ? 24 : 8;
      const offset = (step % 3 - 1) / 10;
      const value = this.scenario === "mixed" ? sample.value
        : this.scenario === "high" && step % 16 >= 4 && step % 16 < 12 ? sensor.criticalAbove + 1
        : normal + offset;
      if (queue.length < 16) queue.push({ ...sample, value });

      // Only the temperature sensor loses its link; the meter stays online.
      if (this.scenario === "disconnect" && sensor.metric === "temperature_c"
        && step % 24 >= 4 && step % 24 < 12) continue;
      if (this.scenario === "noise" && step % 5 === 4) {
        await submit({ ...sample, value: "invalid" });
      }

      // Replay older samples in order, with at most four requests per tick.
      for (let sent = 0; sent < 4 && queue.length > 0; sent += 1) {
        const result = await submit(queue[0]);
        if (!result.accepted && result.reason !== "duplicate_message" && result.reason !== "out_of_order") break;
        queue.shift();
      }
    }
  }
}
