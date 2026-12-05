import type { IngestResult, PreparedIngest, TelemetryBatch, TelemetryMonitor } from "./monitor.js";

const MAX_WAITING = 64;

type QueueFailure = { readonly accepted: false; readonly reason: "persistence_unavailable" | "persistence_queue_full" };
export type DurableIngestResult = IngestResult | QueueFailure;

export class DurableIngestion {
  private tail: Promise<void> = Promise.resolve();
  private waiting = 0;
  private pending: PreparedIngest | undefined;

  constructor(
    private readonly monitor: TelemetryMonitor,
    private readonly queue: { enqueue(batch: TelemetryBatch): Promise<boolean> }
  ) {}

  submit(read: () => unknown): Promise<DurableIngestResult> {
    if (this.waiting >= MAX_WAITING) {
      return Promise.resolve({ accepted: false, reason: "persistence_queue_full" });
    }
    this.waiting += 1;
    const operation = this.tail.then(async (): Promise<DurableIngestResult> => {
      if (this.pending) {
        const retry = await this.flush(this.pending);
        if (!retry.accepted) return retry;
      }

      const prepared = this.monitor.prepare(read());
      if (!prepared.accepted) return prepared;
      this.pending = prepared;
      return this.flush(prepared);
    });

    this.tail = operation.then(() => {}, () => {});
    return operation.finally(() => { this.waiting -= 1; });
  }

  private async flush(prepared: PreparedIngest): Promise<DurableIngestResult> {
    let accepted: boolean;
    try {
      accepted = await this.queue.enqueue(prepared.batch);
    } catch {
      // Redis may have committed the write before the connection failed.
      // Keep the same prepared batch and retry its receipt before a new point.
      return { accepted: false, reason: "persistence_unavailable" };
    }

    this.pending = undefined;
    if (!accepted) return { accepted: false, reason: "persistence_queue_full" };
    prepared.commit();
    return { accepted: true };
  }

  async idle(): Promise<void> {
    await this.tail;
  }
}
