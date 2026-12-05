import { readFile } from "node:fs/promises";
import { ALERT_LIMIT, DEMO_SENSORS, TELEMETRY_LIMIT } from "@smart-campus/contracts";
import type { Alert, DashboardSnapshotEvent, PersistenceStatus, TelemetryRecord } from "@smart-campus/contracts";
import { Redis } from "ioredis";
import { Pool } from "pg";
import type { TelemetryBatch } from "./monitor.js";

const STREAM = "smart-campus-iot:persistence:v1:stream";
const RECEIPTS = "smart-campus-iot:persistence:v1:receipts";
const CAPACITY = 10_000;
const BATCH_SIZE = 50;
const IDLE_MS = 500;
const MAX_RETRY_MS = 15_000;

// Retrying the latest message for a sensor is safe even if Redis wrote it but
// the acknowledgement was lost. The size check never trims pending entries.
const enqueueScript = `
local size = redis.call('XLEN', KEYS[1])
if redis.call('HGET', KEYS[2], ARGV[1]) == ARGV[2] then
  return {1, size}
end
if size >= tonumber(ARGV[4]) then
  return {0, size}
end
redis.call('XADD', KEYS[1], '*', 'batch', ARGV[3])
redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
return {1, size + 1}
`;

export class DurableStore {
  private readonly redis: Redis;
  private readonly postgres: Pool;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private work: Promise<void> | undefined;
  private stopped = false;
  private retryMs = IDLE_MS;
  private bufferedEventCount = 0;
  private workerBlocked = false;
  private enqueueFailed = false;

  constructor(databaseUrl: string, redisUrl: string) {
    this.redis = new Redis(redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      connectTimeout: 3000,
      commandTimeout: 3000,
      maxRetriesPerRequest: 0
    });
    this.postgres = new Pool({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 3000,
      statement_timeout: 3000,
      query_timeout: 4000,
      max: 4
    });
    // Command failures are reported by status() and retried by the worker.
    this.redis.on("error", () => {});
    this.postgres.on("error", () => {});
  }

  async initialize(): Promise<DashboardSnapshotEvent["data"]> {
    await this.redis.connect();
    const migration = new URL("../../../infra/migrations/001_initial.sql", import.meta.url);
    await this.postgres.query(await readFile(migration, "utf8"));

    const sensors = Object.values(DEMO_SENSORS);
    for (const sensor of sensors) {
      await this.postgres.query(`
        INSERT INTO sensors (id, name, location, metric, unit) VALUES ($1,$2,$3,$4,$5)
        ON CONFLICT (id) DO NOTHING
      `, [sensor.id, sensor.label, sensor.location, sensor.metric, sensor.unit]);
    }

    // Replay anything left by an earlier API process before restoring sequences.
    while (await this.flushBatch() === BATCH_SIZE) {
      // flushBatch consumes only entries already committed to PostgreSQL.
    }

    const ids = sensors.map((sensor) => sensor.id);
    const telemetry = await this.postgres.query<{ payload: TelemetryRecord }>(`
      SELECT item.payload FROM sensors
      CROSS JOIN LATERAL (
        SELECT payload FROM telemetry WHERE sensor_id = sensors.id
        ORDER BY sequence DESC LIMIT $2
      ) AS item
      WHERE sensors.id = ANY($1::text[])
    `, [ids, TELEMETRY_LIMIT]);
    const alerts = await this.postgres.query<{ payload: Alert }>(`
      SELECT item.payload FROM sensors
      CROSS JOIN LATERAL (
        SELECT payload FROM alerts WHERE sensor_id = sensors.id
        ORDER BY (status = 'resolved'), updated_at_ms DESC, id DESC LIMIT $2
      ) AS item
      WHERE sensors.id = ANY($1::text[])
    `, [ids, ALERT_LIMIT]);

    return {
      telemetry: telemetry.rows.map(({ payload }) => payload),
      alerts: alerts.rows.map(({ payload }) => payload)
    };
  }

  async enqueue(batch: TelemetryBatch): Promise<boolean> {
    const { sensorId, messageId } = batch.telemetry;
    try {
      const [accepted, size] = await this.redis.eval(
        enqueueScript, 2, STREAM, RECEIPTS, sensorId, messageId, JSON.stringify(batch), CAPACITY
      ) as [number, number];
      this.bufferedEventCount = size;
      this.enqueueFailed = false;
      return accepted === 1;
    } catch (error) {
      this.enqueueFailed = true;
      throw error;
    }
  }

  status(): PersistenceStatus {
    const issue = this.redis.status !== "ready" || this.enqueueFailed ? "redis_unavailable"
      : this.bufferedEventCount >= CAPACITY * 0.8 ? "backlog_limit" : undefined;
    // A healthy worker regularly has a few writes waiting for its next batch.
    const buffering = this.workerBlocked || this.bufferedEventCount > BATCH_SIZE;
    return {
      state: issue ? "degraded" : buffering ? "buffering" : "healthy",
      bufferedEventCount: this.bufferedEventCount,
      observedAtMs: Date.now(),
      ...(issue && { issue })
    };
  }

  start(): void {
    this.schedule(IDLE_MS);
  }

  private schedule(delay: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.work = this.runWorker();
    }, delay);
  }

  private async runWorker(): Promise<void> {
    try {
      const count = await this.flushBatch();
      this.workerBlocked = false;
      this.retryMs = IDLE_MS;
      this.schedule(count === BATCH_SIZE ? 0 : IDLE_MS);
    } catch {
      this.workerBlocked = true;
      this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
      this.schedule(this.retryMs);
    }
  }

  private async flushBatch(): Promise<number> {
    const entries = await this.redis.xrange(STREAM, "-", "+", "COUNT", BATCH_SIZE);
    if (entries.length === 0) {
      this.bufferedEventCount = await this.redis.xlen(STREAM);
      return 0;
    }

    const batches = entries.map(([, fields]): TelemetryBatch => {
      if (fields.length !== 2 || fields[0] !== "batch") {
        throw new Error("Unexpected payload in the persistence stream");
      }
      return JSON.parse(fields[1]) as TelemetryBatch;
    });
    await this.writeBatch(batches);
    await this.redis.xdel(STREAM, ...entries.map(([id]) => id));
    this.bufferedEventCount = await this.redis.xlen(STREAM);
    return entries.length;
  }

  private async writeBatch(batches: readonly TelemetryBatch[]): Promise<void> {
    const client = await this.postgres.connect();
    let failed = false;
    try {
      await client.query("BEGIN");
      const written = await client.query<{ message_id: string }>(`
        INSERT INTO telemetry (message_id, sensor_id, sequence, timestamp_ms, received_at_ms, payload)
        SELECT (point->>'messageId')::uuid, point->>'sensorId', (point->>'sequence')::bigint,
          (point->>'timestampMs')::bigint, (point->>'receivedAtMs')::bigint, point
        FROM jsonb_array_elements($1::jsonb) AS input(point)
        ON CONFLICT DO NOTHING
        RETURNING message_id
      `, [JSON.stringify(batches.map(({ telemetry }) => telemetry))]);

      // A replay after COMMIT never re-applies alert effects for an existing reading.
      const inserted = new Set(written.rows.map(({ message_id }) => message_id));
      const latestAlerts = new Map<string, Alert>();
      for (const { telemetry, alerts } of batches) {
        if (!inserted.delete(telemetry.messageId)) continue;
        for (const alert of alerts) latestAlerts.set(alert.id, alert);
      }
      if (latestAlerts.size) {
        await client.query(`
          INSERT INTO alerts (id, sensor_id, dedupe_key, status, updated_at_ms, payload)
          SELECT (alert->>'id')::uuid, alert->>'sensorId', alert->>'dedupeKey',
            alert->>'status', (alert->>'updatedAtMs')::bigint, alert
          FROM jsonb_array_elements($1::jsonb) AS input(alert)
          ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status,
            updated_at_ms = EXCLUDED.updated_at_ms, payload = EXCLUDED.payload
        `, [JSON.stringify([...latestAlerts.values()])]);
      }
      await client.query("COMMIT");
    } catch (error) {
      failed = true;
      // Closing the connection also rolls back any uncommitted transaction.
      throw error;
    } finally {
      client.release(failed);
    }
  }

  async close(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.work;
    this.redis.disconnect();
    await this.postgres.end();
  }
}
