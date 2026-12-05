import { createRoot } from "react-dom/client";
import { DEMO_SENSORS, TELEMETRY_LIMIT } from "@smart-campus/contracts";
import type { Alert, DemoSensor, PersistenceStatus, TelemetryRecord } from "@smart-campus/contracts";
import { TelemetryChart } from "./telemetry-chart.js";
import { useDashboard } from "./use-dashboard.js";
import "./styles.css";

const sensors = Object.values(DEMO_SENSORS);
const number = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const count = new Intl.NumberFormat("vi-VN");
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

function alertLabel(alert: Alert) {
  if (alert.rule === "statistical_anomaly") return "Bất thường";
  return alert.severity === "critical" ? "Nguy cấp" : "Cảnh báo";
}

const storageStates = {
  pending: { label: "Chờ xác nhận", detail: "Đang lấy trạng thái từ API." },
  offline: { label: "Mất kết nối", detail: "Trạng thái lưu trữ sẽ cập nhật khi API kết nối lại." },
  memory: { label: "Chế độ RAM", detail: "Lịch sử bắt đầu lại khi API khởi động lại." },
  healthy: { label: "Hoạt động", detail: "Redis chuyển dữ liệu sang PostgreSQL." },
  buffering: { label: "Đang lưu tạm", detail: "Redis đang giữ dữ liệu chờ ghi vào PostgreSQL." },
  degraded: { label: "Gián đoạn", detail: "API tạm thời chưa thể nhận mẫu mới khi Redis gặp lỗi." },
  backlog_limit: { label: "Hàng đợi gần đầy", detail: "API sẽ tạm từ chối mẫu mới nếu hàng đợi Redis đầy." }
};

function StorageStatus({ status, connection }: {
  readonly status: PersistenceStatus | null | undefined;
  readonly connection: keyof typeof connectionLabels;
}) {
  const state = connection === "reconnecting" ? "offline"
    : connection !== "connected" || status === undefined ? "pending"
    : status === null ? "memory"
    : status.issue === "backlog_limit" ? "backlog_limit" : status.state;
  const description = storageStates[state];

  return (
    <section className="panel storage-strip" aria-label="Lưu trữ dữ liệu" data-state={state}>
      <div className="storage-main">
        <div className="storage-heading">
          <h2>Lưu trữ dữ liệu</h2>
          <span className={`storage-state ${state}`} role="status">{description.label}</span>
        </div>
        <p>{description.detail}</p>
      </div>
      {connection === "connected" && status && status.issue !== "redis_unavailable" && (
        <div className="storage-queue">
          <span>Mẫu chờ ghi</span>
          <strong>{count.format(status.bufferedEventCount)}</strong>
        </div>
      )}
    </section>
  );
}

function SensorSummary({ sensor, telemetry, alerts, stale }: {
  readonly sensor: DemoSensor;
  readonly telemetry: readonly TelemetryRecord[];
  readonly alerts: readonly Alert[];
  readonly stale: boolean;
}) {
  const latest = telemetry.at(-1);
  const peak = latest ? Math.max(...telemetry.map((point) => point.value)) : undefined;
  const openAlerts = alerts.filter((alert) => alert.status === "open");
  const activeAlert = openAlerts.find((alert) => alert.severity === "critical")
    ?? openAlerts.find((alert) => alert.rule === "threshold_warning")
    ?? openAlerts[0];
  const stateLabel = stale ? "Chờ mẫu mới" : activeAlert
    ? alertLabel(activeAlert)
    : latest ? "Bình thường" : "Chờ dữ liệu";
  const stateColor = stale ? "warning" : activeAlert?.rule === "statistical_anomaly" ? "anomaly"
    : activeAlert?.severity ?? (latest ? "normal" : "");
  return (
    <article className="panel metric" data-metric={sensor.metric}>
      <div className="metric-header">
        <div>
          <h2>{sensor.label}</h2>
          <p>{sensor.location}</p>
        </div>
        <span className={`metric-status level ${stateColor}`}>{stateLabel}</span>
      </div>
      <strong>{formatReading(latest?.value, sensor.unitLabel)}</strong>
      <p>{latest ? `${stale ? "Mẫu cuối lúc" : "Nhận lúc"} ${timestamp.format(latest.receivedAtMs)}` : "Đang chờ mẫu đầu tiên"}</p>
      <div className="metric-foot">
        <span>Cao nhất {formatReading(peak, sensor.unitLabel)}</span>
        <span>{telemetry.length}/{TELEMETRY_LIMIT} mẫu</span>
      </div>
    </article>
  );
}

function Dashboard() {
  const { telemetry, alerts, persistence, connection, sensorStale, telemetryStale, replayedAlerts, incompleteReplay } = useDashboard();
  const recentAlerts = Object.values(alerts).flat().sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  const activeCount = recentAlerts.filter((alert) => alert.status === "open").length;
  const connectedButStale = connection === "connected" && telemetryStale;
  const stale = (connection !== "connected" || telemetryStale)
    && Object.values(telemetry).some((series) => series.length > 0);

  return (
    <>
      <header className="masthead">
        <div className="topbar container">
          <div className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>Smart Campus</div>
          <span className={`connection ${connectedButStale ? "stalled" : connection}`} role="status">
            <span className="status-dot" aria-hidden="true" />
            {connectedButStale ? "Chưa có mẫu mới" : connectionLabels[connection]}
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

        <StorageStatus status={persistence} connection={connection} />

        {stale && <p className="notice" role="status">{connectedButStale
          ? "API vẫn kết nối. Dashboard đang giữ mẫu cuối trong lúc chờ dữ liệu mới."
          : "Đang hiển thị dữ liệu cuối cùng trước khi mất kết nối."}</p>}

        <section className="summary" aria-label="Tóm tắt cảm biến">
          {sensors.map((sensor) => (
            <SensorSummary key={sensor.id} sensor={sensor} telemetry={telemetry[sensor.metric]} alerts={alerts[sensor.metric]}
              stale={connection === "connected" && sensorStale[sensor.metric]} />
          ))}
        </section>

        <div className="workspace">
          <div className="charts">
            {sensors.map((sensor) => (
              <section className="panel chart-panel" key={sensor.id}>
                <div className="section-head">
                  <div><h2>{sensor.label} theo thời gian</h2><p>Thời điểm đo</p></div>
                  <span className="chart-unit">{sensor.unitLabel}</span>
                </div>
                <TelemetryChart sensor={sensor} points={telemetry[sensor.metric]} />
                <ul className="legend" aria-label="Chú thích biểu đồ">
                  <li><i />{sensor.label}</li>
                  <li><i className="legend-warning" />Cảnh báo {sensor.warningAbove} {sensor.unitLabel}</li>
                  <li><i className="legend-critical" />Nguy cấp {sensor.criticalAbove} {sensor.unitLabel}</li>
                  <li><i className="legend-anomaly" />Điểm bất thường</li>
                </ul>
              </section>
            ))}
          </div>

          <section className="panel alerts-panel">
            <div className="section-head">
              <div><h2>Cảnh báo gần đây</h2><p>{activeCount} cảnh báo đang mở</p></div>
            </div>
            {connection === "connected" && incompleteReplay
              ? <p className="alert-replay-note">Một số sự kiện cũ nằm ngoài bộ đệm. Danh sách đã tải trạng thái gần nhất.</p>
              : connection === "connected" && replayedAlerts > 0
                ? <p className="alert-replay-note">Đã nhận bù {replayedAlerts} sự kiện sau khi kết nối lại.</p>
                : null}
            {recentAlerts.length === 0
              ? <p className="empty">Chưa ghi nhận vượt ngưỡng hay điểm đo bất thường.</p>
              : <ul className="alerts">
                {recentAlerts.map((alert) => (
                  <li key={alert.id} className={`alert-row ${alert.rule === "statistical_anomaly" ? "anomaly" : alert.severity}`} data-metric={alert.metric}>
                    <div className="alert-top">
                      <span className="alert-type">{alertLabel(alert)}</span>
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
