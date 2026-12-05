export class TelemetryMetrics {
  private readonly rejections = new Map<string, number>();
  private readonly lastLog = new Map<string, number>();
  private accepted = 0;

  accept(): void {
    this.accepted += 1;
  }

  reject(reason: string): void {
    this.rejections.set(reason, (this.rejections.get(reason) ?? 0) + 1);
    const now = Date.now();
    if (now - (this.lastLog.get(reason) ?? 0) >= 5000) {
      this.lastLog.set(reason, now);
      console.warn(`telemetry_rejected reason=${reason}`);
    }
  }

  snapshot() {
    return {
      telemetry_accepted_total: this.accepted,
      telemetry_rejected_total: [...this.rejections.values()].reduce((total, count) => total + count, 0),
      telemetry_rejected_by_reason: Object.fromEntries(this.rejections)
    };
  }
}
