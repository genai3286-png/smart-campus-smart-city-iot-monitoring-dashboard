import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DEMO_SENSORS } from "@smart-campus/contracts";
import { WebSocket, WebSocketServer } from "ws";
import { simulateTelemetry } from "../../simulator/src/telemetry.js";
import { TelemetryMonitor } from "./monitor.js";

const host = "127.0.0.1";
const configuredPort = Number(process.env.PORT ?? 3000);
const dashboard = new URL("../../dashboard/dist/", import.meta.url);
const wsServer = new WebSocketServer({ noServer: true, maxPayload: 4096 });

const monitor = new TelemetryMonitor((event) => {
  const message = JSON.stringify(event);
  for (const client of wsServer.clients) {
    if (client.readyState !== WebSocket.OPEN) continue;
    if (client.bufferedAmount > 64 * 1024) {
      // A new connection starts with a fresh snapshot if a client falls behind.
      client.terminate();
      continue;
    }
    client.send(message);
  }
});

function sendJson(response: ServerResponse, status: number, data: object): void {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(data));
}

async function ingest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
    request.resume();
    sendJson(response, 415, { error: "content_type_must_be_json" });
    return;
  }

  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > 4096) {
      request.resume();
      sendJson(response, 413, { error: "payload_too_large" });
      return;
    }
    chunks.push(chunk);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    sendJson(response, 400, { error: "invalid_json" });
    return;
  }

  const result = monitor.ingest(payload);
  if (result.accepted) {
    sendJson(response, 202, result);
    return;
  }
  sendJson(response, result.reason === "schema_validation_failed" ? 400 : 409, { error: result.reason });
}

async function handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const path = request.url?.split("?")[0] ?? "";

  if (request.method === "GET" && path === "/api/health") {
    sendJson(response, 200, { status: "ok", source: "simulator" });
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
  if (request.url !== "/ws" || (origin !== undefined && !localOrigin)) {
    socket.destroy();
    return;
  }
  wsServer.handleUpgrade(request, socket, head, (client) => {
    client.on("error", () => client.terminate());
    client.send(JSON.stringify(monitor.snapshot()));
  });
});

function publishSamples(): void {
  const now = Date.now();
  for (const sensor of Object.values(DEMO_SENSORS)) {
    monitor.ingest(simulateTelemetry(sensor, monitor.nextSequence(sensor.id), now));
  }
}

server.listen(configuredPort, host, () => {
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : configuredPort;
  publishSamples();
  const simulator = setInterval(publishSamples, 1000);
  console.log(`Smart Campus IoT · http://${host}:${port}`);

  const shutdown = () => {
    clearInterval(simulator);
    for (const client of wsServer.clients) client.terminate();
    wsServer.close();
    server.close();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
});
