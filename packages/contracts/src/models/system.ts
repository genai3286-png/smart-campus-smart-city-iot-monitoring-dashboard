import type { ConnectionState, EpochMilliseconds } from "./common.js";

export type SystemComponent =
  | "ingestion"
  | "rules_engine"
  | "websocket_hub"
  | "redis_buffer"
  | "postgres_worker";

export type ComponentHealth = "healthy" | "degraded" | "unavailable";

export interface ComponentStatus {
  readonly component: SystemComponent;
  readonly health: ComponentHealth;
  readonly observedAtMs: EpochMilliseconds;
  readonly detail?: string;
}

/** State exposed to the dashboard whenever durable persistence is at risk. */
export interface PersistenceStatus {
  readonly state: "healthy" | "buffering" | "degraded";
  readonly bufferedEventCount: number;
  readonly observedAtMs: EpochMilliseconds;
  readonly issue?: "redis_unavailable" | "backlog_limit";
}

export interface StreamStatus {
  readonly connection: ConnectionState;
  readonly lastEventAtMs?: EpochMilliseconds;
  readonly isStale: boolean;
}
