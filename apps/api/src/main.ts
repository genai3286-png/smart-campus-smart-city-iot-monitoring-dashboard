import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { SCHEMA_VERSION } from "@smart-campus/contracts";
import type { DashboardEvent, PersistenceStatus } from "@smart-campus/contracts";
import { WebSocket, WebSocketServer } from "ws";
import { DemoSimulator, parseScenario } from "../../simulator/src/scenarios.js";
import { AlertJournal } from "./alert-journal.js";
import { DurableIngestion } from "./durable-ingestion.js";
import type { DurableIngestResult } from "./durable-ingestion.js";
import { TelemetryMonitor } from "./monitor.js";
import { DurableStore } from "./persistence.js";
import { TelemetryMetrics } from "./telemetry-metrics.js";

const host = "127.0.0.1";
const configuredPort = Number(process.env.PORT ?? 3000);
const dashboard = new URL("../../dashboard/dist/", import.meta.url);
const wsServer = new WebSocketServer({ noServer: true, maxPayload: 4096 });
const telemetryMetrics = new TelemetryMetrics();
const alertJournal = new AlertJournal();
let store: DurableStore | undefined;
let durableIngestion: DurableIngestion | undefined;
let closing = false;

function broadcast(event: DashboardEvent): void {
  alertJournal.record(event);
  const message = JSON.stringify(event);
  for (const client of wsServer.clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    if (client.bufferedAmount > 64 * 1024) {
      // A stale chart point can be skipped. Important events are recovered using
      // the alert cursor and the latest snapshot after reconnecting.
      if (event.type === "telemetry.update") continue;
      client.terminate();
      continue;
    }
    client.send(message);
  }
}

const monitor = new TelemetryMonitor(broadcast);

let lastPersistenceStatus: PersistenceStatus | undefined;
function publishPersistenceStatus(): void {
  const current = store?.status();
  if (!current || wsServer.clients.size === 0) return;

  const previous = lastPersistenceStatus;
  if (previous && current.state === previous.state && current.issue === previous.issue
    && current.bufferedEventCount === previous.bufferedEventCount
    && current.observedAtMs - previous.observedAtMs < 4000) return;

  lastPersistenceStatus = current;
  broadcast({
    schemaVersion: SCHEMA_VERSION,
    eventId: randomUUID(),
    type: "system.persistence_status",
    occurredAtMs: current.observedAtMs,
    data: current
  });
}

async function submit(read: () => unknown): Promise<DurableIngestResult> {
  if (closing) return { accepted: false, reason: "persistence_unavailable" };
  const result = durableIngestion ? await durableIngestion.submit(read) : monitor.ingest(read());
  if (result.accepted) telemetryMetrics.accept();
  else telemetryMetrics.reject(result.reason);
  return result;
}

function sendJson(response: ServerResponse, status: number, data: object): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

async function ingest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    request.resume();
    telemetryMetrics.reject("content_type_must_be_json");
    sendJson(response, 415, { error: "content_type_must_be_json" });
    return;
  }

  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > 4096) {
      request.resume();
      telemetryMetrics.reject("payload_too_large");
      sendJson(response, 413, { error: "payload_too_large" });
      return;
    }
    chunks.push(chunk);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    telemetryMetrics.reject("invalid_json");
    sendJson(response, 400, { error: "invalid_json" });
    return;
  }

  const result = await submit(() => payload);
  if (result.accepted) {
    sendJson(response, 202, result);
    return;
  }
  if (result.reason === "persistence_unavailable" || result.reason === "persistence_queue_full") {
    response.setHeader("Retry-After", "1");
    sendJson(response, 503, { error: result.reason });
    return;
  }
  sendJson(response, result.reason === "schema_validation_failed" ? 400 : 409, { error: result.reason });
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = request.url?.split("?")[0] ?? "";

  if (request.method === "GET" && path === "/api/health") {
    sendJson(response, 200, {
      status: "ok",
      source: "simulator",
      ...(store && { persistence: store.status() })
    });
    return;
  }
  if (request.method === "GET" && path === "/api/metrics") {
    sendJson(response, 200, telemetryMetrics.snapshot());
    return;
  }
  if (request.method === "POST" && path === "/api/telemetry") {
    await ingest(request, response);
    return;
  }
  if (request.method !== "GET") {
    sendJson(response, 404, { error: "not_found" });
    return;
  }

  const asset = /^\/assets\/[\w.-]+\.(js|css)$/.exec(path);
  if (path !== "/" && !asset) {
    sendJson(response, 404, { error: "not_found" });
    return;
  }

  const file = path === "/" ? "index.html" : path.slice(1);
  let contents: Buffer;
  try {
    contents = await readFile(new URL(file, dashboard));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    sendJson(response, path === "/" ? 503 : 404, {
      error: path === "/" ? "dashboard_not_built" : "not_found"
    });
    return;
  }

  const contentType = path === "/" ? "text/html" : asset?.[1] === "css" ? "text/css" : "text/javascript";
  response.writeHead(200, { "Content-Type": `${contentType}; charset=utf-8` });
  response.end(contents);
}

const server = createServer((request, response) => {
  void handleRequest(request, response).catch((error: unknown) => {
    if (response.destroyed) return;
    if (response.headersSent) {
      response.destroy();
      return;
    }
    console.error(error);
    sendJson(response, 500, { error: "internal_error" });
  });
});

server.on("upgrade", (request, socket, head) => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : configuredPort;
  const origin = request.headers.origin;
  const localOrigin = origin === `http://${host}:${port}` || origin === `http://localhost:${port}`;
  const [path, query] = (request.url ?? "").split("?", 2);
  if (path !== "/ws" || (origin !== undefined && !localOrigin)) {
    socket.destroy();
    return;
  }
  wsServer.handleUpgrade(request, socket, head, (client) => {
    client.on("error", () => client.terminate());
    const snapshot = monitor.snapshot();
    const persistence = store?.status();
    const cursor = new URLSearchParams(query).get("after");
    client.send(JSON.stringify({
      ...snapshot,
      data: {
        ...snapshot.data,
        alertReplay: alertJournal.readAfter(cursor),
        ...(persistence && { persistence })
      }
    }));
  });
});

let publishing = false;
async function publishSamples(simulator: DemoSimulator): Promise<void> {
  if (publishing || closing) return;
  publishing = true;
  try {
    await simulator.tick(Date.now(), (id) => monitor.nextSequence(id), (point) => submit(() => point));
  } catch {
    console.error("Simulator could not publish a reading");
  } finally {
    publishing = false;
  }
}

async function start(): Promise<void> {
  const demo = new DemoSimulator(parseScenario(process.env.SIMULATOR_SCENARIO));
  const { DATABASE_URL: databaseUrl, REDIS_URL: redisUrl } = process.env;
  if (Boolean(databaseUrl) !== Boolean(redisUrl)) {
    throw new Error("Set both DATABASE_URL and REDIS_URL to enable durable storage");
  }
  if (databaseUrl && redisUrl) {
    store = new DurableStore(databaseUrl, redisUrl);
    try {
      monitor.restore(await store.initialize());
    } catch {
      await store.close();
      throw new Error("Could not initialize durable storage. Check that PostgreSQL and Redis are reachable.");
    }
    durableIngestion = new DurableIngestion(monitor, store);
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(configuredPort, host, () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch {
    await store?.close();
    throw new Error(`Could not bind API to ${host}:${configuredPort}`);
  }

  store?.start();
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : configuredPort;
  await publishSamples(demo);
  const simulator = setInterval(() => void publishSamples(demo), 1000);
  const storageUpdates = store ? setInterval(publishPersistenceStatus, 1000) : undefined;
  console.log(`Smart Campus IoT · http://${host}:${port}`);

  const shutdown = async () => {
    if (closing) return;
    closing = true;
    clearInterval(simulator);
    clearInterval(storageUpdates);
    for (const client of wsServer.clients) client.terminate();
    wsServer.close();
    server.close();
    server.closeAllConnections();
    await durableIngestion?.idle();
    await store?.close();
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
}

start().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "API startup failed");
  process.exitCode = 1;
});
