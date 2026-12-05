CREATE TABLE IF NOT EXISTS sensors (
  id text PRIMARY KEY,
  name text NOT NULL,
  location text NOT NULL,
  metric text NOT NULL,
  unit text NOT NULL
);

CREATE TABLE IF NOT EXISTS telemetry (
  message_id uuid PRIMARY KEY,
  sensor_id text NOT NULL REFERENCES sensors(id),
  sequence bigint NOT NULL CHECK (sequence > 0),
  timestamp_ms bigint NOT NULL,
  received_at_ms bigint NOT NULL,
  payload jsonb NOT NULL,
  UNIQUE (sensor_id, sequence)
);

CREATE INDEX IF NOT EXISTS telemetry_by_sensor_time ON telemetry (sensor_id, timestamp_ms DESC);

CREATE TABLE IF NOT EXISTS alerts (
  id uuid PRIMARY KEY,
  sensor_id text NOT NULL REFERENCES sensors(id),
  dedupe_key text NOT NULL,
  status text NOT NULL CHECK (status IN ('open', 'acknowledged', 'resolved')),
  updated_at_ms bigint NOT NULL,
  payload jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS alerts_by_sensor_latest ON alerts (sensor_id, updated_at_ms DESC);
CREATE INDEX IF NOT EXISTS alerts_by_dedupe_and_status ON alerts (dedupe_key, status);
