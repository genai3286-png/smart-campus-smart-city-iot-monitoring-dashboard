import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { DEMO_SENSORS, SCHEMA_VERSION, TELEMETRY_LIMIT } from "@smart-campus/contracts";
import type { DashboardEvent, DemoSensor, TelemetryMessage } from "@smart-campus/contracts";
import { Redis } from "ioredis";
import { Pool } from "pg";
import { WebSocket } from "ws";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const docker = process.platform === "win32" ? "docker.exe" : "docker";
const run = promisify(execFile);
const stream = "smart-campus-iot:persistence:v1:stream";

async function freePort(): Promise<number> {
  const listener = createServer();
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  return address.port;
}

async function waitFor<T>(label: string, read: () => T | Promise<T>, timeout = 24_000): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await read();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(150);
  }
  throw new Error(`${label} did not complete within ${timeout} ms`, { cause: lastError });
}

async function post(base: string, body: string): Promise<{ status: number; data: unknown }> {
  const response = await fetch(`${base}/api/telemetry`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(6500)
  });
  return { status: response.status, data: await response.json() };
}

test("durable API buffers outages, replays safely, and restores dashboard history", { timeout: 180_000 }, async (t) => {
  const { stdout: contextHost } = await run(docker, ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]);
  const host = (!process.env.DOCKER_CONTEXT && process.env.DOCKER_HOST || contextHost).trim();
  assert.match(host, /^(?:npipe:\/+\.\/pipe\/|unix:\/\/\/|tcp:\/\/(?:127\.0\.0\.1|localhost):)/i,
    "Run the recovery test against a local Docker engine");

  const project = `smart-campus-e2e-${randomUUID().slice(0, 12)}`;
  const pgPort = await freePort();
  let redisPort = await freePort();
  while (redisPort === pgPort) redisPort = await freePort();
  const databaseUrl = `postgresql://smart_campus:smart_campus_local@127.0.0.1:${pgPort}/smart_campus`;
  const redisUrl = `redis://127.0.0.1:${redisPort}/0`;
  const compose = (...args: string[]) => run(docker, [
    "compose", "--project-name", project, "-f", "infra/docker-compose.yml", ...args
  ], {
    cwd: repo, timeout: 90_000, windowsHide: true,
    env: { ...process.env, SMART_CAMPUS_PG_PORT: String(pgPort), SMART_CAMPUS_REDIS_PORT: String(redisPort) }
  });

  let api: ReturnType<typeof spawn> | undefined;
  let socket: WebSocket | undefined;
  let redis: Redis | undefined;
  let pg: Pool | undefined;

  async function stopApi() {
    socket?.terminate();
    if (api && api.exitCode === null && api.signalCode === null) {
      const stopped = once(api, "exit", { signal: AbortSignal.timeout(7000) });
      api.kill();
      await stopped;
    }
  }

  t.after(async () => {
    try {
      await stopApi();
    } finally {
      redis?.disconnect();
      try {
        await pg?.end();
      } finally {
        // Only this invocation's randomly named project contains the test data.
        await compose("down", "--volumes");
      }
    }
  });

  await compose("up", "--detach", "--wait", "--wait-timeout", "45");
  const database = pg = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 1500, query_timeout: 2500 });
  const queue = redis = new Redis(redisUrl, { maxRetriesPerRequest: 0, commandTimeout: 2500 });
  database.on("error", () => {});
  queue.on("error", () => {});
  const frames: DashboardEvent[] = [];

  async function connect(base: string, cursor?: string) {
    const url = new URL("/ws", base.replace("http:", "ws:"));
    if (cursor) url.searchParams.set("after", cursor);
    const offset = frames.length;
    const client = socket = new WebSocket(url);
    client.on("error", () => {});
    client.on("message", (raw) => frames.push(JSON.parse(raw.toString()) as DashboardEvent));
    const initial = await waitFor("dashboard snapshot", () => frames[offset], 5000);
    assert.ok(initial.type === "dashboard.snapshot");
    return initial.data;
  }

  async function startApi() {
    const child = api = spawn(process.execPath, ["--import", "tsx", "apps/api/src/main.ts"], {
      cwd: repo, windowsHide: true,
      env: { ...process.env, PORT: "0", DATABASE_URL: databaseUrl, REDIS_URL: redisUrl, SIMULATOR_SCENARIO: "normal" }
    });
    assert.ok(child.stdout && child.stderr);
    let base: string | undefined;
    let stderr = "";
    child.stderr.on("data", (chunk) => { stderr = (stderr + String(chunk)).slice(-2000); });
    child.stdout.on("data", (chunk) => { base ??= String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]; });
    try {
      await waitFor("API startup", () => base, 12_000);
    } catch (error) {
      throw new Error(`The durable API did not start: ${stderr}`, { cause: error });
    }
    assert.ok(base);
    frames.length = 0;
    return { base, snapshot: await connect(base) };
  }

  const { temperature_c: temperature, power_kw: power } = DEMO_SENSORS;
  const reading = (sequence: number, sensor: DemoSensor = temperature): TelemetryMessage => ({
    schemaVersion: SCHEMA_VERSION,
    type: "telemetry",
    messageId: randomUUID(),
    sensorId: sensor.id,
    metric: sensor.metric,
    unit: sensor.unit,
    value: sensor.criticalAbove + 3,
    timestampMs: Date.now(),
    sequence
  });
  const stateFrame = (state: "healthy" | "buffering" | "degraded", from: number) =>
    frames.slice(from).find((frame) => frame.type === "system.persistence_status" && frame.data.state === state);

  const initial = await startApi();
  const { base } = initial;
  assert.equal(initial.snapshot.persistence?.state, "healthy");
  await compose("stop", "postgres");
  assert.deepEqual(await post(base, '{"broken"'), { status: 400, data: { error: "invalid_json" } });
  const first = reading(2000);
  const outageStart = frames.length;
  assert.equal((await post(base, JSON.stringify(first))).status, 202);
  await waitFor("live sample during database outage", () => frames.find((frame) =>
    frame.type === "telemetry.update" && frame.data.messageId === first.messageId));
  const lastSeenAlert = await waitFor("temperature threshold alert", () => frames.slice(outageStart).find((frame) =>
    frame.type === "alert.open" && frame.data.rule === "threshold_critical" && frame.data.sensorId === temperature.id));
  await waitFor("dashboard buffering status", () => stateFrame("buffering", outageStart));
  const pending = (await queue.xrange(stream, "-", "+")).find(([, fields]) =>
    JSON.parse(fields[1]).telemetry.messageId === first.messageId);
  assert.ok(pending, "valid accepted sample is still in Redis");
  assert.equal((await post(base, JSON.stringify(first))).status, 409);
  assert.equal((await post(base, JSON.stringify(reading(1999)))).status, 409);
  const response = await fetch(`${base}/api/metrics`, { signal: AbortSignal.timeout(4000) });
  const metrics = await response.json() as { telemetry_rejected_by_reason: Record<string, number> };
  for (const reason of ["invalid_json", "duplicate_message", "out_of_order"]) {
    assert.ok(metrics.telemetry_rejected_by_reason[reason] >= 1);
  }

  // A dashboard is offline while a burst arrives. It can replay alerts without
  // growing its telemetry history past the per-sensor FIFO limit.
  await new Promise<void>((resolve) => {
    assert.ok(socket);
    socket.once("close", resolve);
    socket.terminate();
  });
  const burst: TelemetryMessage[] = [];
  for (let index = 0; index <= TELEMETRY_LIMIT; index += 1) {
    const point = reading(3000 + index * 10, power);
    assert.equal((await post(base, JSON.stringify(point))).status, 202);
    burst.push(point);
  }
  const resumed = await connect(base, lastSeenAlert.eventId);
  assert.equal(resumed.alertReplay?.complete, true);
  assert.ok(resumed.alertReplay?.events.some((event) => event.type === "alert.open" && event.data.sensorId === power.id));
  assert.equal(resumed.telemetry.filter((point) => point.sensorId === power.id).length, TELEMETRY_LIMIT);

  const recoveryStart = frames.length;
  await compose("start", "postgres");
  const rowCount = async () => (await database.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM telemetry WHERE message_id = $1", [first.messageId]
  )).rows[0].count;
  await waitFor("queued sample committed to PostgreSQL", rowCount);
  await waitFor("all burst samples committed to PostgreSQL", async () => (await database.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM telemetry WHERE message_id = ANY($1::uuid[])",
    [burst.map((point) => point.messageId)]
  )).rows[0].count === burst.length);
  await waitFor("dashboard returns to healthy", () => stateFrame("healthy", recoveryStart));
  const duplicate = await queue.xadd(stream, "*", "batch", pending[1][1]);
  assert.ok(duplicate);
  await waitFor("duplicate replay drained", async () => (await queue.xrange(stream, duplicate, duplicate)).length === 0);
  assert.equal(await rowCount(), 1);
  t.diagnostic("PostgreSQL outage, bounded burst, alert replay, and database recovery verified");

  const redisOutageStart = frames.length;
  await compose("stop", "redis");
  assert.equal((await post(base, JSON.stringify(reading(4000)))).status, 503);
  const degraded = await waitFor("dashboard degraded status", () => stateFrame("degraded", redisOutageStart));
  assert.ok(degraded.type === "system.persistence_status");
  assert.equal(degraded.data.issue, "redis_unavailable");
  const redisRecoveryStart = frames.length;
  await compose("start", "redis");
  await waitFor("sampling resumes after Redis restart", () => stateFrame("healthy", redisRecoveryStart)
    && frames.slice(redisRecoveryStart).some((frame) => frame.type === "telemetry.update"));
  t.diagnostic("Redis interruption reports degraded status and rejects new writes with HTTP 503");

  await stopApi();
  const restarted = await startApi();
  assert.ok(restarted.snapshot.telemetry.some((point) => point.messageId === first.messageId));
  assert.ok(restarted.snapshot.alerts.some((alert) => alert.rule === "threshold_critical"));
  assert.equal((await post(restarted.base, JSON.stringify(first))).status, 409);
});
