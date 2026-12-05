import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { DEMO_SENSORS, SCHEMA_VERSION } from "@smart-campus/contracts";
import type { DashboardEvent, DemoSensor } from "@smart-campus/contracts";
import { simulateTelemetry } from "../../simulator/src/telemetry.js";
import { AnomalyWindow } from "../src/anomaly-window.js";
import { TelemetryMonitor } from "../src/monitor.js";

const { temperature_c: temperature, power_kw: power } = DEMO_SENSORS;

function demo() {
  const events: DashboardEvent[] = [];
  let now = 1_800_000_000_000;
  const monitor = new TelemetryMonitor((event) => events.push(event), () => now);

  function report(sensor: DemoSensor, value: number, advanceMs = 1000, clockSkewMs = 0) {
    now += advanceMs;
    assert.deepEqual(monitor.ingest({
      schemaVersion: SCHEMA_VERSION,
      type: "telemetry",
      messageId: randomUUID(),
      sensorId: sensor.id,
      metric: sensor.metric,
      unit: sensor.unit,
      value,
      timestampMs: now + clockSkewMs,
      sequence: monitor.nextSequence(sensor.id)
    }), { accepted: true });
    return monitor.snapshot().data.telemetry.filter((point) => point.sensorId === sensor.id).at(-1)!;
  }

  const openAlerts = () => monitor.snapshot().data.alerts.filter((alert) => alert.status === "open");
  return { events, report, openAlerts };
}

test("the baseline needs five trusted readings from the same sensor", () => {
  const { report, openAlerts } = demo();
  for (let i = 0; i < 4; i += 1) {
    report(temperature, 24);
    report(power, 8);
  }
  report(power, 8);
  assert.equal(report(temperature, 24, 1000, -31_000).quality, "suspect");
  assert.equal(report(temperature, 24).anomaly, undefined);
  assert.equal(report(power, 10.8).anomaly?.sampleCount, 5);
  assert.deepEqual(report(temperature, 26).anomaly, { sampleCount: 5, mean: 24, standardDeviation: 0 });
  assert.equal(openAlerts().filter((alert) => alert.rule === "statistical_anomaly").length, 2);
});

test("anomaly evaluation discards expired readings and keeps at most ten", () => {
  const window = new AnomalyWindow(0.5);
  window.observe(45, 0);
  for (let i = 1; i <= 11; i += 1) window.observe(24, i * 1000);
  assert.equal(window.observe(24.2, 12_000), undefined);
  const anomaly = window.observe(26, 13_000);
  assert.equal(anomaly?.sampleCount, 10);
  assert.ok(anomaly && Math.abs(anomaly.mean - 24.02) < 0.00001);
  assert.equal(window.observe(28, 74_000), undefined);
});

test("threshold alerts work during warm-up and even when the timestamp is suspect", () => {
  const { report, openAlerts } = demo();
  const point = report(temperature, 32, 1000, 31_000);
  assert.equal(point.quality, "suspect");
  assert.equal(point.anomaly, undefined);
  assert.deepEqual(openAlerts().map(({ rule }) => rule), ["threshold_critical"]);
});

test("anomaly and threshold alerts open and resolve independently", () => {
  const { report, openAlerts, events } = demo();
  for (let i = 0; i < 5; i += 1) {
    report(temperature, 24);
    report(power, 8);
  }

  report(temperature, 33);
  report(power, 10.8);
  assert.deepEqual(openAlerts().map(({ dedupeKey }) => dedupeKey).sort(), [
    "building-a-main-power:power_kw:statistical_anomaly",
    "srv-room-01-temp:temperature_c:statistical_anomaly",
    "srv-room-01-temp:temperature_c:threshold_critical"
  ]);

  report(temperature, 24);
  report(temperature, 24, 2000);
  assert.deepEqual(openAlerts().map(({ metric }) => metric), ["power_kw"]);
  report(power, 8);
  report(power, 8, 2000);
  assert.equal(openAlerts().length, 0);
  assert.equal(events.filter((event) => event.type === "alert.resolved").length, 3);
});

test("rapid threshold crossings reuse one alert while escalation is immediate", () => {
  const { report, events, openAlerts } = demo();
  report(temperature, 29);
  const warning = openAlerts().find((alert) => alert.rule === "threshold_warning")!;
  for (let i = 0; i < 20; i += 1) {
    report(temperature, 27, 80);
    report(temperature, 29, 80);
  }
  assert.equal(events.filter((event) => event.type === "alert.open" && event.data.rule === "threshold_warning").length, 1);
  assert.equal(openAlerts().find((alert) => alert.rule === "threshold_warning")?.id, warning.id);
  report(temperature, 33, 10);
  assert.ok(openAlerts().some((alert) => alert.rule === "threshold_critical"));
  assert.ok(!openAlerts().some((alert) => alert.rule === "threshold_warning"));
});

test("repeat alerts keep their IDs and are throttled per rule", () => {
  const { report, openAlerts, events } = demo();
  for (let i = 0; i < 5; i += 1) report(temperature, 24);
  report(temperature, 33);
  const ids = openAlerts().map(({ id }) => id).sort();
  report(temperature, 50);
  assert.equal(events.filter((event) => event.type === "alert.update").length, 0);
  report(temperature, 80, 5000);
  assert.deepEqual(openAlerts().map(({ id }) => id).sort(), ids);
  assert.ok(openAlerts().every((alert) => alert.occurrences === 3));
  assert.equal(events.filter((event) => event.type === "alert.open").length, 2);
  assert.equal(events.filter((event) => event.type === "alert.update").length, 2);
});

test("both simulator streams repeat their below-threshold anomaly after a full cycle", () => {
  let now = 1_800_000_000_000;
  const monitor = new TelemetryMonitor(() => {}, () => now);
  for (let sequence = 1; sequence <= 26; sequence += 1) {
    now += 1000;
    for (const sensor of [temperature, power]) {
      assert.equal(monitor.ingest(simulateTelemetry(sensor, sequence, now)).accepted, true);
    }
  }

  const { telemetry } = monitor.snapshot().data;
  for (const sensor of [temperature, power]) {
    for (const sequence of [6, 26]) {
      const point = telemetry.find((item) => item.sensorId === sensor.id && item.sequence === sequence);
      assert.ok(point?.anomaly && point.value < sensor.warningAbove);
    }
  }
});
