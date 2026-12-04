import { createRoot } from "react-dom/client";
import { DEMO_SENSORS, TELEMETRY_LIMIT } from "@smart-campus/contracts";
import type { Alert, DemoSensor, TelemetryRecord } from "@smart-campus/contracts";
import { TelemetryChart } from "./telemetry-chart.js";
import { useDashboard } from "./use-dashboard.js";
import "./styles.css";

const sensors = Object.values(DEMO_SENSORS);
const number = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const timestamp = new Intl.DateTimeFormat("vi-VN", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
});

const connectionLabels = {
  connecting: "Đang kết nối",
  connected: "Đang nhận dữ liệu",
  reconnecting: "Đang kết nối lại"
};

function formatReading(value: number | undefined, unit: string) {
  return value === undefined ? "–" : `${number.format(value)} ${unit}`;
}

function SensorSummary({ sensor, telemetry, alerts }: {
  readonly sensor: DemoSensor;
  readonly telemetry: readonly TelemetryRecord[];
  readonly alerts: readonly Alert[];
}) {
  const latest = telemetry.at(-1);
  const peak = latest ? Math.max(...telemetry.map((point) => point.value)) : undefined;
  const activeAlert = alerts.find((alert) => alert.status === "open");
  const stateLabel = activeAlert
    ? activeAlert.severity === "critical" ? "Nguy cấp" : "Cảnh báo"
    : latest ? "Bình thường" : "Chờ dữ liệu";
  return (
    <article className="panel metric" data-metric={sensor.metric}>
      <div className="metric-header">
        <div>
          <h2>{sensor.label}</h2>
          <p>{sensor.location}</p>
        </div>
        <span className={`metric-status level ${activeAlert?.severity ?? (latest ? "normal" : "")}`}>{stateLabel}</span>
      </div>
      <strong>{formatReading(latest?.value, sensor.unitLabel)}</strong>
      <p>{latest ? `Nhận lúc ${timestamp.format(latest.receivedAtMs)}` : "Đang chờ mẫu đầu tiên"}</p>
      <div className="metric-foot">
        <span>Cao nhất {formatReading(peak, sensor.unitLabel)}</span>
        <span>{telemetry.length}/{TELEMETRY_LIMIT} mẫu</span>
      </div>
    </article>
  );
}

function Dashboard() {
  const { telemetry, alerts, connection } = useDashboard();
  const recentAlerts = Object.values(alerts).flat().sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const activeCount = recentAlerts.filter((alert) => alert.status === "open").length;
  const stale = connection !== "connected" && Object.values(telemetry).some((series) => series.length > 0);

  return (
    <>
      <header className="masthead">
        <div className="topbar container">
          <div className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>Smart Campus</div>
          <span className={`connection ${connection}`} role="status">
            <span className="status-dot" aria-hidden="true" />{connectionLabels[connection]}
          </span>
        </div>
      </header>

      <main className="container content">
        <div className="page-head">
          <div>
            <h1>Giám sát hạ tầng</h1>
            <p>Tòa A · {sensors.length} cảm biến</p>
          </div>
          <span className="source">Nguồn mô phỏng</span>
        </div>

        {stale && <p className="notice" role="status">Đang hiển thị dữ liệu cuối cùng trước khi mất kết nối.</p>}

        <section className="summary" aria-label="Tóm tắt cảm biến">
          {sensors.map((sensor) => (
            <SensorSummary key={sensor.id} sensor={sensor} telemetry={telemetry[sensor.metric]} alerts={alerts[sensor.metric]} />
          ))}
        </section>

        <div className="workspace">
          <div className="charts">
            {sensors.map((sensor) => (
              <section className="panel chart-panel" key={sensor.id}>
                <div className="section-head">
                  <div><h2>{sensor.label} theo thời gian</h2><p>Thời điểm máy chủ nhận mẫu</p></div>
                  <span className="chart-unit">{sensor.unitLabel}</span>
                </div>
                <TelemetryChart sensor={sensor} points={telemetry[sensor.metric]} />
                <ul className="legend" aria-label="Chú thích biểu đồ">
                  <li><i />{sensor.label}</li>
                  <li><i className="legend-warning" />Cảnh báo {sensor.warningAbove} {sensor.unitLabel}</li>
                  <li><i className="legend-critical" />Nguy cấp {sensor.criticalAbove} {sensor.unitLabel}</li>
                </ul>
              </section>
            ))}
          </div>

          <section className="panel alerts-panel">
            <div className="section-head">
              <div><h2>Cảnh báo gần đây</h2><p>{activeCount} cảnh báo đang mở</p></div>
            </div>
            {recentAlerts.length === 0
              ? <p className="empty">Cảnh báo sẽ hiện ở đây khi cảm biến đạt ngưỡng.</p>
              : <ul className="alerts">
                {recentAlerts.map((alert) => (
                  <li key={alert.id} className={`alert-row ${alert.severity}`} data-metric={alert.metric}>
                    <div className="alert-top">
                      <span className="alert-type">{alert.severity === "critical" ? "Nguy cấp" : "Cảnh báo"}</span>
                      <time dateTime={new Date(alert.openedAtMs).toISOString()}>
                        {timestamp.format(alert.openedAtMs)}
                      </time>
                    </div>
                    <p>{alert.message}</p>
                    <span className="alert-meta">
                      {alert.status === "open" ? "Đang mở" : "Đã đóng"} · {formatReading(alert.latestValue, DEMO_SENSORS[alert.metric].unitLabel)}
                    </span>
                  </li>
                ))}
              </ul>}
          </section>
        </div>
      </main>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Dashboard />);
