import { createRoot } from "react-dom/client";
import { SERVER_ROOM_SENSOR, TELEMETRY_LIMIT } from "@smart-campus/contracts";
import { TemperatureChart } from "./temperature-chart.js";
import { useDashboard } from "./use-dashboard.js";
import "./styles.css";

const degrees = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const timestamp = new Intl.DateTimeFormat("vi-VN", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false
});

const connectionLabels = {
  connecting: "Đang kết nối",
  connected: "Đang nhận dữ liệu",
  reconnecting: "Đang kết nối lại"
};

function formatTemperature(value: number | undefined) {
  return value === undefined ? "–" : `${degrees.format(value)} °C`;
}

function Dashboard() {
  const { telemetry, alerts, connection } = useDashboard();
  const latest = telemetry.at(-1);
  const peak = latest ? Math.max(...telemetry.map((point) => point.value)) : undefined;
  const activeAlert = alerts.find((alert) => alert.status === "open");
  const stateLabel = activeAlert
    ? activeAlert.severity === "critical" ? "Nguy cấp" : "Cảnh báo"
    : latest ? "Bình thường" : "Chờ dữ liệu";
  const stale = Boolean(latest) && connection !== "connected";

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
            <h1>Giám sát phòng máy chủ</h1>
            <p>{SERVER_ROOM_SENSOR.location} <span aria-hidden="true">/</span> {SERVER_ROOM_SENSOR.id}</p>
          </div>
          <span className="source">Nguồn mô phỏng</span>
        </div>

        {stale && <p className="notice" role="status">Đang hiển thị dữ liệu cuối cùng trước khi mất kết nối.</p>}

        <section className="summary" aria-label="Tóm tắt nhiệt độ">
          <div className="panel metric">
            <p>Nhiệt độ hiện tại</p>
            <strong>{formatTemperature(latest?.value)}</strong>
            <span>{latest ? `Nhận lúc ${timestamp.format(latest.receivedAtMs)}` : "Đang chờ mẫu đầu tiên"}</span>
          </div>
          <div className="panel metric">
            <p>Cao nhất trong biểu đồ</p>
            <strong>{formatTemperature(peak)}</strong>
            <span>{telemetry.length}/{TELEMETRY_LIMIT} mẫu</span>
          </div>
          <div className="panel metric">
            <p>Trạng thái ngưỡng</p>
            <strong className={`level ${activeAlert?.severity ?? (latest ? "normal" : "")}`}>{stateLabel}</strong>
            <span>Cảnh báo {SERVER_ROOM_SENSOR.warningCelsius} °C · Nguy cấp {SERVER_ROOM_SENSOR.criticalCelsius} °C</span>
          </div>
        </section>

        <div className="workspace">
          <section className="panel chart-panel">
            <div className="section-head">
              <div><h2>Nhiệt độ theo thời gian</h2><p>Thời điểm máy chủ nhận mẫu</p></div>
              <span className="chart-unit">°C</span>
            </div>
            <TemperatureChart points={telemetry} />
            <ul className="legend" aria-label="Chú thích biểu đồ">
              <li><i className="legend-temperature" />Nhiệt độ</li>
              <li><i className="legend-warning" />Ngưỡng cảnh báo</li>
              <li><i className="legend-critical" />Ngưỡng nguy cấp</li>
            </ul>
          </section>

          <section className="panel alerts-panel">
            <div className="section-head">
              <div><h2>Cảnh báo gần đây</h2><p>{activeAlert ? "1 cảnh báo đang mở" : "0 cảnh báo đang mở"}</p></div>
            </div>
            {alerts.length === 0
              ? <p className="empty">Cảnh báo sẽ hiện ở đây khi nhiệt độ đạt ngưỡng.</p>
              : <ul className="alerts">
                {alerts.map((alert) => (
                  <li key={alert.id} className={`alert-row ${alert.severity}`}>
                    <div className="alert-top">
                      <span className="alert-type">{alert.severity === "critical" ? "Nguy cấp" : "Cảnh báo"}</span>
                      <time dateTime={new Date(alert.openedAtMs).toISOString()}>
                        {timestamp.format(alert.openedAtMs)}
                      </time>
                    </div>
                    <p>{alert.message}</p>
                    <span className="alert-meta">
                      {alert.status === "open" ? "Đang mở" : "Đã đóng"} · {formatTemperature(alert.latestValue)}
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
