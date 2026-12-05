import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { DEMO_SENSORS, SCHEMA_VERSION, TELEMETRY_LIMIT } from "@smart-campus/contracts";
import type { AlertRealtimeEvent, DashboardEvent, TelemetryRecord, TelemetryUpdateEvent } from "@smart-campus/contracts";
import { projectTimeline } from "../../dashboard/src/telemetry-chart.js";
import { applyDashboardEvent, initialDashboardData } from "../../dashboard/src/use-dashboard.js";
import { DemoSimulator, parseScenario } from "../../simulator/src/scenarios.js";
import { simulateTelemetry } from "../../simulator/src/telemetry.js";
import { AlertJournal } from "../src/alert-journal.js";
import { TelemetryMonitor } from "../src/monitor.js";

const startedAt = 1_800_000_000_000;
const temperature = DEMO_SENSORS.temperature_c;

test("the disconnected sensor buffers and replays original timestamps in sequence", async () => {
  const sim = new DemoSimulator(parseScenario("disconnect"));
  let now = startedAt;
  const monitor = new TelemetryMonitor(() => {}, () => now);
  for (let tick = 0; tick < 15; tick += 1) {
    now = startedAt + tick * 1000;
    await sim.tick(now, (id) => monitor.nextSequence(id), async (point) => monitor.ingest(point));
    if (tick === 11) {
      const samples = monitor.snapshot().data.telemetry;
      assert.equal(samples.filter((point) => point.metric === "power_kw").length, 12);
      assert.equal(samples.filter((point) => point.metric === "temperature_c").length, 4);
    }
  }
  const recovered = monitor.snapshot().data.telemetry.filter((point) => point.metric === "temperature_c");
  assert.deepEqual(recovered.map((point) => point.sequence), Array.from({ length: 15 }, (_, index) => index + 1));
  assert.equal(recovered[4].timestampMs, startedAt + 4000);
  assert.equal(recovered[4].receivedAtMs, startedAt + 12000);
});

test("noisy input is rejected without replacing either sensor's next valid reading", async () => {
  const sim = new DemoSimulator(parseScenario("noise"));
  let now = startedAt;
  let rejected = 0;
  const monitor = new TelemetryMonitor(() => {}, () => now);
  for (let tick = 0; tick < 5; tick += 1) {
    now = startedAt + tick * 1000;
    await sim.tick(now, (id) => monitor.nextSequence(id), async (point) => {
      const result = monitor.ingest(point);
      if (!result.accepted) {
        assert.equal(result.reason, "schema_validation_failed");
        rejected += 1;
      }
      return result;
    });
  }
  assert.equal(rejected, 2);
  assert.equal(monitor.snapshot().data.telemetry.length, 10);
});

test("invalid, duplicate and out-of-order readings never produce a second broadcast", () => {
  const events: DashboardEvent[] = [];
  const monitor = new TelemetryMonitor((event) => events.push(event), () => startedAt);
  const first = simulateTelemetry(temperature, 2, startedAt);
  assert.equal(monitor.ingest({ ...first, unit: "kilowatt" }).accepted, false);
  assert.equal(monitor.ingest(first).accepted, true);
  assert.deepEqual(monitor.ingest({ ...first, sequence: 3 }), { accepted: false, reason: "duplicate_message" });
  assert.deepEqual(monitor.ingest(simulateTelemetry(temperature, 1, startedAt)), { accepted: false, reason: "out_of_order" });
  assert.equal(events.filter((event) => event.type === "telemetry.update").length, 1);
});

test("dashboard has a hard FIFO limit and ignores stale sequences", () => {
  const update = (sequence: number): TelemetryUpdateEvent => ({
    schemaVersion: SCHEMA_VERSION,
    type: "telemetry.update",
    eventId: randomUUID(),
    occurredAtMs: startedAt,
    data: {
      ...simulateTelemetry(temperature, sequence, startedAt),
      receivedAtMs: startedAt,
      quality: "good",
      isOutOfOrder: false
    }
  });
  let dashboard = initialDashboardData;
  for (let sequence = 1; sequence <= 120; sequence += 1) {
    dashboard = applyDashboardEvent(dashboard, update(sequence));
  }
  assert.equal(dashboard.telemetry.temperature_c.length, TELEMETRY_LIMIT);
  assert.equal(dashboard.telemetry.temperature_c[0].sequence, 121 - TELEMETRY_LIMIT);
  assert.equal(applyDashboardEvent(dashboard, update(115)), dashboard);
});

test("chart places backfilled readings at measurement time and clamps clock skew", () => {
  const record = (sequence: number, timestampOffset: number, quality: TelemetryRecord["quality"]): TelemetryRecord => ({
    ...simulateTelemetry(temperature, sequence, startedAt + timestampOffset),
    receivedAtMs: startedAt + 10_000,
    quality,
    isOutOfOrder: false
  });
  const points = projectTimeline([
    record(1, 1000, "good"), record(2, 2000, "good"),
    record(3, -90_000, "suspect"), record(4, 20_000, "good")
  ]);
  assert.deepEqual(points.map((point) => point.plotAtMs - startedAt), [1000, 2000, 10_000, 10_000]);
});

test("alert replay excludes acknowledged frames and declares a truncated cursor", () => {
  const alerts: AlertRealtimeEvent[] = [];
  const monitor = new TelemetryMonitor((event) => {
    if (event.type === "alert.open") alerts.push(event);
  }, () => startedAt);
  monitor.ingest({ ...simulateTelemetry(temperature, 1, startedAt), value: 30 });
  monitor.ingest({ ...simulateTelemetry(temperature, 2, startedAt), value: 33 });
  const journal = new AlertJournal(2);
  const [first, second] = alerts;
  journal.record(first);
  journal.record(second);
  assert.deepEqual(journal.readAfter(first.eventId), { complete: true, cursor: second.eventId, events: [second] });
  const third = { ...second, eventId: randomUUID() };
  journal.record(third);
  assert.deepEqual(journal.readAfter(first.eventId), { complete: false, cursor: third.eventId, events: [second, third] });
});
