import type { TelemetryAnomaly } from "@smart-campus/contracts";

const MAX_SAMPLES = 10;
const MIN_SAMPLES = 5;
const WINDOW_MS = 60_000;
const STANDARD_DEVIATIONS = 3;

interface WindowSample {
  readonly value: number;
  readonly receivedAtMs: number;
}

export class AnomalyWindow {
  private samples: WindowSample[] = [];

  constructor(private readonly minDeviation: number) {}

  copy(): AnomalyWindow {
    const copy = new AnomalyWindow(this.minDeviation);
    copy.samples = [...this.samples];
    return copy;
  }

  observe(value: number, receivedAtMs: number): TelemetryAnomaly | undefined {
    const cutoff = receivedAtMs - WINDOW_MS;
    const baseline = this.samples.filter((sample) =>
      sample.receivedAtMs >= cutoff && sample.receivedAtMs <= receivedAtMs
    );
    this.samples = [...baseline, { value, receivedAtMs }].slice(-MAX_SAMPLES);

    const sampleCount = baseline.length;
    if (sampleCount < MIN_SAMPLES) return undefined;

    const mean = baseline.reduce((sum, sample) => sum + sample.value, 0) / sampleCount;
    const squaredDifferences = baseline.reduce((sum, sample) => sum + (sample.value - mean) ** 2, 0);
    const standardDeviation = Math.sqrt(squaredDifferences / (sampleCount - 1));
    const threshold = Math.max(this.minDeviation, STANDARD_DEVIATIONS * standardDeviation);

    return Math.abs(value - mean) >= threshold ? { sampleCount, mean, standardDeviation } : undefined;
  }
}
