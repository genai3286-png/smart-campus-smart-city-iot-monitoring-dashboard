import { useEffect, useRef } from "react";
import { TELEMETRY_LIMIT } from "@smart-campus/contracts";
import type { DemoSensor, TelemetryRecord } from "@smart-campus/contracts";

const clock = new Intl.DateTimeFormat("vi-VN", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
});

export function projectTimeline(points: readonly TelemetryRecord[]) {
  return points.map((point) => ({
    ...point,
    plotAtMs: point.quality === "good" ? Math.min(point.timestampMs, point.receivedAtMs) : point.receivedAtMs
  })).sort((a, b) => a.plotAtMs - b.plotAtMs || a.sequence - b.sequence);
}

function drawChart(canvas: HTMLCanvasElement, sensor: DemoSensor, readings: readonly TelemetryRecord[]) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width < 120 || height < 100) return;

  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.scale(ratio, ratio);
  ctx.font = "12px system-ui, sans-serif";

  const left = 52;
  const right = width - 20;
  const top = 16;
  const bottom = height - 32;
  const points = projectTimeline(readings);
  const values = points.map((point) => point.value);
  const { warningAbove, criticalAbove } = sensor;
  const stepSize = criticalAbove - warningAbove;
  const min = Math.min(warningAbove - 2 * stepSize, ...values);
  const max = Math.max(criticalAbove + stepSize, ...values);
  const y = (value: number) => bottom - (value - min) / (max - min) * (bottom - top);

  for (let step = 0; step <= 4; step += 1) {
    const value = min + (max - min) * step / 4;
    ctx.fillStyle = "#9cacc4";
    ctx.textAlign = "right";
    ctx.fillText(Number.isInteger(value) ? String(value) : value.toFixed(1), left - 10, y(value) + 4);
    ctx.strokeStyle = "#24334b";
    ctx.beginPath();
    ctx.moveTo(left, y(value));
    ctx.lineTo(right, y(value));
    ctx.stroke();
  }

  const end = points.at(-1)?.plotAtMs ?? Date.now();
  const start = Math.min(end - (TELEMETRY_LIMIT - 1) * 1000, points[0]?.plotAtMs ?? end);
  const x = (time: number) => left + (time - start) / (end - start) * (right - left);

  const ticks = width < 440 ? 2 : 4;
  if (points.length > 0) {
    for (let step = 0; step <= ticks; step += 1) {
      const time = start + (end - start) * step / ticks;
      ctx.fillStyle = "#9cacc4";
      ctx.textAlign = step === 0 ? "left" : step === ticks ? "right" : "center";
      ctx.fillText(clock.format(time), x(time), height - 8);
    }
  }

  for (const [value, color] of [[warningAbove, "#e9ad63"], [criticalAbove, "#fb818e"]] as const) {
    ctx.strokeStyle = color;
    ctx.setLineDash([5, 6]);
    ctx.beginPath();
    ctx.moveTo(left, y(value));
    ctx.lineTo(right, y(value));
    ctx.stroke();
  }
  ctx.setLineDash([]);

  const last = points.at(-1);
  if (!last) return;
  const first = points[0];
  const trace = () => {
    ctx.moveTo(x(first.plotAtMs), y(first.value));
    for (const point of points) ctx.lineTo(x(point.plotAtMs), y(point.value));
  };

  const fill = ctx.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, "rgba(86, 207, 243, 0.3)");
  fill.addColorStop(1, "rgba(86, 207, 243, 0.01)");
  ctx.fillStyle = fill;
  ctx.beginPath();
  trace();
  ctx.lineTo(x(last.plotAtMs), bottom);
  ctx.lineTo(x(first.plotAtMs), bottom);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = "#6cdef5";
  ctx.lineWidth = 2.5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.beginPath();
  trace();
  ctx.stroke();
  ctx.fillStyle = "#a7efff";
  ctx.beginPath();
  ctx.arc(x(last.plotAtMs), y(last.value), 4, 0, 2 * Math.PI);
  ctx.fill();

  for (const point of points) {
    if (!point.anomaly) continue;
    ctx.beginPath();
    ctx.arc(x(point.plotAtMs), y(point.value), 5, 0, 2 * Math.PI);
    ctx.fillStyle = "#ceb4ff";
    ctx.fill();
    ctx.strokeStyle = "#111c30";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
}

export function TelemetryChart({ sensor, points }: {
  readonly sensor: DemoSensor;
  readonly points: readonly TelemetryRecord[];
}) {
  const chart = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = chart.current;
    if (!canvas) return;
    const redraw = () => drawChart(canvas, sensor, points);
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas);
    redraw();
    return () => observer.disconnect();
  }, [points, sensor]);

  return <canvas ref={chart} className="telemetry-chart" role="img"
    aria-label={`${sensor.label} theo thời điểm đo (${sensor.unitLabel}), điểm bất thường màu tím`} />;
}
