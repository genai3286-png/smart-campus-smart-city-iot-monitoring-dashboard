import assert from "node:assert/strict";
import test from "node:test";
import { DEMO_SENSORS } from "@smart-campus/contracts";
import type { DashboardEvent } from "@smart-campus/contracts";
import { simulateTelemetry } from "../../simulator/src/telemetry.js";
import { DurableIngestion } from "../src/durable-ingestion.js";
import { TelemetryMonitor } from "../src/monitor.js";
import type { TelemetryBatch } from "../src/monitor.js";

const sensor = DEMO_SENSORS.temperature_c;
const now = 1_800_000_000_000;

test("durable ingestion waits for acknowledgement before changing live state", async () => {
  const events: DashboardEvent[] = [];
  const monitor = new TelemetryMonitor((event) => events.push(event), () => now);
  let confirm!: (accepted: boolean) => void;
  const ack = new Promise<boolean>((resolve) => { confirm = resolve; });
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => { entered = resolve; });
  const ingress = new DurableIngestion(monitor, { enqueue: () => { entered(); return ack; } });

  const point = simulateTelemetry(sensor, 1, now);
  const request = ingress.submit(() => point);
  await waiting;
  assert.equal(monitor.nextSequence(sensor.id), 1);
  assert.equal(events.length, 0);

  confirm(true);
  assert.deepEqual(await request, { accepted: true });
  assert.equal(monitor.nextSequence(sensor.id), 2);
  assert.equal(events.length, 1);
});

test("a lost acknowledgement retries the exact same batch and broadcasts once", async () => {
  const events: DashboardEvent[] = [];
  const monitor = new TelemetryMonitor((event) => events.push(event), () => now);
  const attempts: TelemetryBatch[] = [];
  const ingress = new DurableIngestion(monitor, {
    enqueue: async (batch) => {
      attempts.push(batch);
      if (attempts.length === 1) throw new Error("connection interrupted");
      return true;
    }
  });

  const point = { ...simulateTelemetry(sensor, 1, now), value: 33 };
  assert.deepEqual(await ingress.submit(() => point), { accepted: false, reason: "persistence_unavailable" });
  assert.equal(events.length, 0);
  assert.equal(monitor.nextSequence(sensor.id), 1);

  assert.deepEqual(await ingress.submit(() => point), { accepted: false, reason: "duplicate_message" });
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0], attempts[1]);
  assert.deepEqual(events.map((event) => event.type), ["telemetry.update", "alert.open"]);
  assert.equal(attempts[0].alerts[0].rule, "threshold_critical");
});

test("a full queue leaves the rejected reading and its alerts out of live state", async () => {
  const events: DashboardEvent[] = [];
  const monitor = new TelemetryMonitor((event) => events.push(event), () => now);
  let hasSpace = false;
  const ingress = new DurableIngestion(monitor, { enqueue: async () => hasSpace });

  const point = { ...simulateTelemetry(sensor, 1, now), value: 33 };
  assert.deepEqual(await ingress.submit(() => point), { accepted: false, reason: "persistence_queue_full" });
  assert.equal(monitor.snapshot().data.alerts.length, 0);
  assert.equal(monitor.nextSequence(sensor.id), 1);

  hasSpace = true;
  assert.deepEqual(await ingress.submit(() => simulateTelemetry(sensor, 1, now)), { accepted: true });
  assert.equal(events.length, 1);
});

test("restored telemetry continues its sequence and reuses the active alert ID", () => {
  const original = new TelemetryMonitor(() => {}, () => now);
  const point = { ...simulateTelemetry(sensor, 20, now), value: 33 };
  assert.equal(original.ingest(point).accepted, true);
  const snapshot = original.snapshot().data;

  const events: DashboardEvent[] = [];
  const resumed = new TelemetryMonitor((event) => events.push(event), () => now + 6000);
  resumed.restore(snapshot);
  assert.equal(resumed.nextSequence(sensor.id), 21);
  assert.equal(resumed.ingest({ ...simulateTelemetry(sensor, 21, now + 6000), value: 34 }).accepted, true);
  const alert = events.find((event) => event.type === "alert.update");
  assert.equal(alert?.data.id, snapshot.alerts[0].id);
  assert.equal(alert?.data.occurrences, 2);
});
