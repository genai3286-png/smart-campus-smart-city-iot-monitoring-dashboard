import type { EpochMilliseconds, SchemaVersion, UUID } from "./common.js";
import type { Alert } from "./alert.js";
import type { PersistenceStatus, ComponentStatus } from "./system.js";
import type { TelemetryRecord } from "./telemetry.js";

export interface RealtimeEvent<TType extends string, TData> {
  readonly schemaVersion: SchemaVersion;
  readonly eventId: UUID;
  readonly type: TType;
  readonly occurredAtMs: EpochMilliseconds;
  readonly data: TData;
}

export type TelemetryUpdateEvent = RealtimeEvent<
  "telemetry.update",
  TelemetryRecord
>;

export type AlertOpenEvent = RealtimeEvent<"alert.open", Alert>;
export type AlertUpdateEvent = RealtimeEvent<"alert.update", Alert>;
export type AlertResolvedEvent = RealtimeEvent<"alert.resolved", Alert>;
export type AlertRealtimeEvent = AlertOpenEvent | AlertUpdateEvent | AlertResolvedEvent;

export interface AlertReplay {
  readonly cursor?: UUID;
  readonly complete: boolean;
  readonly events: readonly AlertRealtimeEvent[];
}

/** Bounded state sent first whenever a dashboard connects. */
export type DashboardSnapshotEvent = RealtimeEvent<"dashboard.snapshot", {
  readonly telemetry: readonly TelemetryRecord[];
  readonly alerts: readonly Alert[];
  readonly persistence?: PersistenceStatus;
  readonly alertReplay?: AlertReplay;
}>;

export type ComponentStatusEvent = RealtimeEvent<
  "system.component_status",
  ComponentStatus
>;

export type PersistenceStatusEvent = RealtimeEvent<
  "system.persistence_status",
  PersistenceStatus
>;

/** Every event that may be sent from the backend WebSocket hub to a client. */
export type DashboardEvent =
  | DashboardSnapshotEvent
  | TelemetryUpdateEvent
  | AlertRealtimeEvent
  | ComponentStatusEvent
  | PersistenceStatusEvent;
