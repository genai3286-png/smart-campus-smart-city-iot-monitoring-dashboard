export const SERVER_ROOM_SENSOR = {
  id: "srv-room-01-temp",
  name: "Nhiệt độ phòng máy chủ",
  location: "Phòng máy chủ · Tòa A",
  metric: "temperature_c",
  unit: "celsius",
  warningCelsius: 28,
  criticalCelsius: 32
} as const;

export const TELEMETRY_LIMIT = 60;
export const ALERT_LIMIT = 8;
