import type { AlertRealtimeEvent, AlertReplay, DashboardEvent } from "@smart-campus/contracts";

export class AlertJournal {
  private readonly events: AlertRealtimeEvent[] = [];

  constructor(private readonly capacity = 128) {}

  record(event: DashboardEvent): void {
    if (event.type !== "alert.open" && event.type !== "alert.update" && event.type !== "alert.resolved") return;
    this.events.push(event);
    if (this.events.length > this.capacity) this.events.shift();
  }

  readAfter(cursor: string | null): AlertReplay {
    const latest = this.events.at(-1)?.eventId;
    if (!cursor) return { cursor: latest, complete: true, events: [] };
    const index = this.events.findIndex((event) => event.eventId === cursor);
    return { cursor: latest, complete: index !== -1, events: this.events.slice(index + 1) };
  }
}
