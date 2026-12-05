# Smart Campus IoT Monitoring Dashboard

Nền tảng MVP để mô phỏng cảm biến hạ tầng trong campus, phát hiện bất thường theo thời gian thực và hiển thị cho Team Lead qua Command Center.

> Mục tiêu của phiên bản đầu: chạy được **2 loại telemetry** - nhiệt độ phòng máy chủ và công suất điện - từ simulator đến dashboard qua WebSocket, có cảnh báo ngưỡng và lịch sử ngắn hạn.

## Chạy bản demo

Trong thư mục repo, dùng Node.js 22.12 trở lên.

```powershell
npm ci
npm run dev
```

Mở [dashboard local](http://127.0.0.1:3000). Simulator phát một mẫu nhiệt độ phòng máy chủ và một mẫu công suất điện Tòa A mỗi giây. Ở mẫu thứ sáu của mỗi chu kỳ, cả hai cảm biến tạo điểm bất thường dưới ngưỡng cố định. Dashboard đánh dấu các điểm này bằng màu tím, rồi hiển thị cảnh báo ngưỡng khi simulator tiếp tục tăng giá trị.

- `GET /api/health` kiểm tra API. `POST /api/telemetry` nhận JSON với `messageId` mới, `timestampMs` hiện tại và `sequence` lớn hơn mẫu gần nhất của cùng cảm biến. API kiểm tra cặp cảm biến, metric và đơn vị đo trước khi nhận mẫu.
- `GET /api/metrics` trả số mẫu đã nhận và bị từ chối theo lý do. Log chỉ chứa mã lý do, với tối đa một dòng cho mỗi lý do trong 5 giây.
- `/ws` gửi `dashboard.snapshot` với tối đa 60 mẫu và 8 cảnh báo **cho mỗi cảm biến**, sau đó phát các sự kiện cập nhật. Biểu đồ đặt mẫu gửi bù tại giờ đo. Mẫu có đồng hồ lệch dùng giờ nhận và biểu đồ giới hạn mọi điểm ở thời điểm API đã nhận.
- Để kiểm tra kết nối lại, giữ dashboard mở, dừng API bằng Ctrl+C rồi chạy `npm start`. Dashboard giữ các điểm đang hiển thị khi mất kết nối và đồng bộ lại từ API khi kết nối thành công.
- `npm test` chạy các kiểm thử nhanh. `npm run typecheck` kiểm tra TypeScript. `npm run build` tạo bản build dashboard.

Chế độ mặc định lưu dữ liệu trong RAM của API. Khi API khởi động lại, lịch sử bắt đầu lại. Bật chế độ dưới đây để giữ dữ liệu qua các lần khởi động.

### Kịch bản simulator

Đặt `$env:SIMULATOR_SCENARIO = "disconnect"` rồi chạy `npm run dev`, hoặc chạy lại `npm start` nếu đã build. Bỏ biến bằng `Remove-Item Env:SIMULATOR_SCENARIO` để trở về `mixed`.

| Kịch bản | Hiện tượng quan sát |
| --- | --- |
| `mixed` | Lần lượt có mẫu bình thường, điểm bất thường và vượt ngưỡng. |
| `normal` | Hai cảm biến dao động nhẹ dưới ngưỡng. |
| `high` | Hai cảm biến lên mức nguy cấp rồi trở lại bình thường. |
| `disconnect` | Cảm biến nhiệt độ ngắt trong 8 nhịp, công tơ điện tiếp tục gửi. Nhiệt độ gửi bù theo sequence khi kết nối lại. |
| `noise` | Simulator gửi mẫu sai kiểu định kỳ. Bộ đếm từ chối tăng và biểu đồ chỉ nhận dữ liệu hợp lệ. |

## Chạy với Redis và PostgreSQL

Khởi động Docker Desktop rồi chạy từ thư mục repo trong PowerShell.

```powershell
docker compose -f infra/docker-compose.yml up -d --wait
$env:DATABASE_URL = "postgresql://smart_campus:smart_campus_local@127.0.0.1:55432/smart_campus"
$env:REDIS_URL = "redis://127.0.0.1:56379/0"
npm run dev
```

Đây là cấu hình phát triển cho một tiến trình API, với hai cổng database chỉ mở trên loopback. Khi cả hai URL được đặt, API cần cả Redis và PostgreSQL ở lần khởi động. API áp dụng migration, ghi bù các mục còn trong Redis, rồi khôi phục lịch sử biểu đồ, cảnh báo và sequence.

- Mẫu hợp lệ được đưa vào Redis Stream trước khi API trả `202` và phát WebSocket. Khi PostgreSQL gián đoạn trong lúc API đang chạy, worker giữ dữ liệu trong Redis và tự thử lại. Mỗi lô được xóa khỏi Redis sau khi giao dịch PostgreSQL hoàn tất.
- Mục **Lưu trữ dữ liệu** trên dashboard hiển thị chế độ RAM, tình trạng ghi và số mẫu đang chờ. API cung cấp trạng thái qua `GET /api/health`, thuộc tính `persistence` trong `dashboard.snapshot` và sự kiện `system.persistence_status`. Một lô nhỏ đang chờ ghi trong chu kỳ bình thường vẫn có trạng thái `healthy`.
- Khi Redis mất kết nối hoặc hàng đợi 10.000 mẫu đã đầy, API trả `503` kèm `Retry-After`. Khi thử lại, giữ nguyên `messageId` và payload. Phản hồi `409 duplicate_message` nghĩa là mẫu đó đã được nhận trong cửa sổ chống trùng.
- Để thử phục hồi, dùng terminal thứ hai chạy `docker compose -f infra/docker-compose.yml stop postgres`. Dashboard chuyển sang **Đang lưu tạm** và số mẫu chờ tăng. Chạy `docker compose -f infra/docker-compose.yml start postgres` để ghi bù và quan sát trạng thái trở về **Hoạt động**.
- Để quay lại chế độ RAM, dừng API, bỏ hai biến môi trường trong terminal bằng `Remove-Item Env:DATABASE_URL, Env:REDIS_URL`, rồi khởi động lại API.

### Kiểm thử phục hồi tự động

Chạy `npm run test:e2e` khi Docker Desktop đang chạy. Bài kiểm thử tạo Redis/PostgreSQL với cổng và volume riêng, gửi JSON sai và một đợt dữ liệu dồn, ngắt từng dịch vụ, rồi xác nhận phát lại cảnh báo, ghi bù không trùng và khôi phục lịch sử sau khi API khởi động lại. Tài nguyên kiểm thử được dọn khi kết thúc.

GitHub Actions chạy typecheck, unit test, build và kiểm thử phục hồi khi có thay đổi trên nhánh MVP hoặc pull request vào `main`.

## 1. Nguyên tắc kiến trúc

Hệ thống ưu tiên một luồng dữ liệu rõ ràng, hợp đồng sự kiện dùng chung và các hàng đợi có giới hạn. Không thành phần nào được tin tưởng dữ liệu đầu vào chưa qua kiểm tra.

```mermaid
flowchart LR
  SIM[IoT Simulator] -->|Mẫu JSON| ING[Kiểm tra schema và chống trùng]
  ING --> ENG[Ngưỡng cố định và sliding window]
  ENG -->|Chế độ lưu trữ| BUF[Redis Stream]
  BUF -->|Ghi theo lô| DB[(PostgreSQL)]
  BUF -->|Đã nhận mẫu| HUB[WebSocket]
  ENG -->|Chế độ RAM| HUB
  HUB --> UI[React Dashboard]
```

### Quyết định nền tảng

- **Monorepo TypeScript**: cùng kiểu dữ liệu cho simulator, backend và frontend.
- **Backend**: HTTP trên Node.js, thư viện `ws` và xác thực telemetry dựa trên cấu hình từng cảm biến.
- **Frontend**: React + TypeScript; biểu đồ đọc state đã được giới hạn kích thước.
- **Lưu trữ**: PostgreSQL là nguồn dữ liệu chính; Redis Stream là bộ đệm bền vững khi database chậm hoặc tạm mất kết nối.
- **Thời gian**: tất cả timestamp trên wire và database là Unix epoch milliseconds UTC (`timestampMs`). Không dùng giờ cục bộ để so sánh hay sắp xếp.

## 2. Cấu trúc repo

```text
smart-campus-iot/
├─ apps/
│  ├─ api/                 # Nhận telemetry, rules engine, REST health, WebSocket hub
│  ├─ simulator/           # Phát giả dữ liệu sensor và các tình huống lỗi
│  └─ dashboard/           # React Command Center
├─ packages/
│  └─ contracts/           # Schema, type và hằng số event dùng chung
├─ infra/
│  ├─ docker-compose.yml   # PostgreSQL + Redis cho local development
│  └─ migrations/          # Schema database
├─ docs/
│  └─ decisions/           # Architecture Decision Records (ADR)
└─ README.md
```

`packages/contracts` chứa kiểu dữ liệu sự kiện dùng chung cho simulator, API và dashboard. Thay đổi phá vỡ wire contract cần tăng `schemaVersion` và được review.

## 3. Hợp đồng dữ liệu cốt lõi

### Telemetry gửi vào backend

```json
{
  "schemaVersion": 1,
  "type": "telemetry",
  "messageId": "0cbe3ee4-5cc1-4c5c-8e82-6bc87c81cf04",
  "sensorId": "srv-room-01-temp",
  "metric": "temperature_c",
  "value": 27.4,
  "unit": "celsius",
  "timestampMs": 1791772800000,
  "sequence": 1842
}
```

Schema bắt buộc kiểm tra trước khi vào pipeline:

- Công suất điện dùng `sensorId: "building-a-main-power"`, `metric: "power_kw"` và `unit: "kilowatt"`. Nhiệt độ dùng cấu hình trong ví dụ trên.
- `messageId` là UUID, dùng để dedupe trong một cửa sổ thời gian.
- `sensorId`, `metric`, `unit` phải thuộc allow-list đã đăng ký.
- `value` phải là số hữu hạn và nằm trong miền vật lý hợp lệ; JSON thiếu trường, sai kiểu hoặc thừa cấu trúc quan trọng bị từ chối.
- `timestampMs` là số nguyên UTC. Server ghi nhận thêm `receivedAtMs`; dữ liệu lệch quá xa được gắn cờ, không âm thầm sửa thời gian gốc.
- `sequence` tăng dần theo cảm biến. API trả `409 out_of_order` khi mẫu đến sau có sequence cũ. Mẫu gửi bù hợp lệ giữ nguyên timestamp đo.

### Event backend phát cho dashboard

```json
{
  "schemaVersion": 1,
  "eventId": "3816d662-f669-4213-8460-5dcb6d3c6c7a",
  "type": "telemetry.update",
  "occurredAtMs": 1791772800150,
  "data": {
    "schemaVersion": 1,
    "type": "telemetry",
    "messageId": "0cbe3ee4-5cc1-4c5c-8e82-6bc87c81cf04",
    "sensorId": "srv-room-01-temp",
    "metric": "temperature_c",
    "value": 27.4,
    "unit": "celsius",
    "timestampMs": 1791772800000,
    "sequence": 1842,
    "receivedAtMs": 1791772800150,
    "quality": "good",
    "isOutOfOrder": false
  }
}
```

Event cảnh báo dùng `type: "alert.open" | "alert.update" | "alert.resolved"` với các trường `id`, `dedupeKey`, `severity`, `rule`, `sensorId`, `openedAtMs` và `latestValue` trong `data`.

Dashboard kết nối lại bằng `/ws?after=<eventId>`. Thuộc tính `alertReplay` của snapshot chứa cursor mới, các sự kiện còn trong vùng đệm 128 sự kiện và cờ `complete`. Nếu cursor hết hạn, dashboard đồng bộ trạng thái mới nhất và thông báo về phần lịch sử vượt vùng đệm.

Mẫu bất thường có thêm trường tùy chọn `anomaly` trong `data` của `telemetry.update` và trong lịch sử của `dashboard.snapshot`. Trường này chứa `sampleCount`, `mean` và `standardDeviation` của cửa sổ tham chiếu. Cảnh báo tương ứng có `rule: "statistical_anomaly"`.

## 4. Rules engine cho MVP

Hai metric khởi tạo và ngưỡng mặc định (để demo, phải đưa vào cấu hình trước production):

| Metric | Sensor mẫu | Cảnh báo | Nguy cấp | Window |
| --- | --- | ---: | ---: | ---: |
| `temperature_c` | `srv-room-01-temp` | >= 28 C | >= 32 C | 10 mẫu / 60 giây |
| `power_kw` | `building-a-main-power` | >= 12 kW | >= 15 kW | 10 mẫu / 60 giây |

Thứ tự xử lý một điểm đo trong bản demo:

1. Validate JSON, chuẩn hóa UTC và dedupe theo `messageId`.
2. So sánh mẫu hợp lệ với tối đa 10 mẫu tin cậy trước đó của cùng cảm biến trong 60 giây gần nhất, tính theo thời điểm API nhận mẫu. Cần ít nhất 5 mẫu tham chiếu.
3. Gắn `anomaly` khi độ lệch tuyệt đối đạt cả 3 lần độ lệch chuẩn mẫu và biên tối thiểu của cảm biến (0,5 °C hoặc 0,5 kW). Mẫu có timestamp lệch trên 30 giây được đánh dấu `suspect` và được loại khỏi phép tính thống kê.
4. Cập nhật cửa sổ tham chiếu bằng mẫu vừa nhận nếu mẫu tin cậy. Phát telemetry và đánh giá hai nhóm cảnh báo độc lập.
5. Mở cảnh báo và nâng mức ngay. Đóng hoặc hạ mức khi có thêm mẫu xác nhận tín hiệu đã hạ trong ít nhất 2 giây. Các cập nhật cùng cảnh báo được gộp, tối đa một lần gửi mỗi 5 giây.

Ngưỡng cố định được đánh giá ngay khi mẫu được chấp nhận, kể cả khi cửa sổ còn thiếu mẫu hoặc mẫu mang nhãn `suspect`.

## 5. Khả năng chịu lỗi bắt buộc

| Rủi ro | Hành vi cần có từ đầu |
| --- | --- |
| Sensor hoặc mạng mất kết nối | Dashboard phân biệt quá hạn từng cảm biến với mất WebSocket và giữ mẫu cuối. WebSocket kết nối lại với backoff có jitter. Simulator gửi bù mẫu đã giữ theo sequence. |
| JSON lỗi hoặc dữ liệu rác | Chặn tại ingress, log lý do đã được sanitize, tăng metric `telemetry_rejected_total`; không broadcast dữ liệu lỗi. |
| Nhiều WebSocket event cùng lúc | Xử lý theo hàng đợi tuần tự theo sensor/metric và bỏ event đã cũ theo `sequence`/`timestampMs`. |
| Browser tăng bộ nhớ | Dashboard giữ FIFO **60 điểm/cảm biến**, xử lý event theo lô tối đa 256 mục và dọn listener/timer khi unmount. |
| Alert storm | Aggregate ở server theo `dedupeKey`; telemetry có thể batch, alert không được đánh rơi. |
| PostgreSQL không sẵn sàng | API xếp mẫu vào Redis Stream. Worker thử lại theo khoảng chờ tăng dần. `/api/health` báo `degraded` khi Redis lỗi hoặc hàng đợi đạt 80% sức chứa. |
| Client chậm | Có thể bỏ qua điểm đo khi socket bị nghẽn. Với cảnh báo hoặc trạng thái, API đóng socket để dashboard đồng bộ snapshot và phát lại cảnh báo còn trong vùng đệm. |

## 6. Mô hình dữ liệu tối thiểu

```text
sensors(id, name, location, metric, unit)
telemetry(message_id, sensor_id, sequence, timestamp_ms, received_at_ms, payload)
alerts(id, sensor_id, dedupe_key, status, updated_at_ms, payload)
```

PostgreSQL lưu bản ghi đầy đủ trong cột `payload` kiểu JSONB. `message_id` và cặp `(sensor_id, sequence)` đều có ràng buộc unique. Các cột riêng phục vụ tra cứu theo cảm biến và thời gian. WebSocket khôi phục tối đa 60 mẫu và 8 cảnh báo mỗi cảm biến.

## 7. Phạm vi MVP

- **Contracts và API** chia sẻ kiểu sự kiện, xác thực mẫu và đo số lần từ chối theo lý do.
- **Backend và simulator** phát hai cảm biến theo năm kịch bản, xếp mẫu hợp lệ vào Redis và ghi bù theo lô vào PostgreSQL.
- **Rules** phát hiện vượt ngưỡng, bất thường và gộp dao động nhanh quanh ngưỡng.
- **Dashboard** giữ biểu đồ có giới hạn, phân biệt quá hạn từng cảm biến, đồng bộ lại cảnh báo và hiển thị trạng thái lưu trữ.
- **Kiểm thử** bao gồm tải dồn, Redis/PostgreSQL gián đoạn, mẫu sai, mẫu trùng và việc khôi phục sau khi API khởi động lại.

## 8. Phân công theo blueprint

| Vai trò | Chủ sở hữu phần việc đầu tiên |
| --- | --- |
| Team Lead | Chốt contract/ADR, giới hạn MVP, test acceptance và điều phối integration. |
| Backend | Simulator, ingestion validation, database schema, Redis buffer, WebSocket hub. |
| Algorithms | Sliding window, threshold/anomaly rules, dedupe, debounce/throttle và test edge cases. |
| Frontend | Command Center, WebSocket client queue, chart FIFO, reconnection state và performance cleanup. |

## 9. Definition of Done cho MVP

- Simulator phát được hai sensor và dashboard cập nhật dưới 1 giây trong môi trường local.
- Payload sai không đi qua pipeline; payload lặp không tạo điểm hoặc alert lặp.
- Vượt ngưỡng mở cảnh báo, alert storm được gộp, và cảnh báo không mất khi client chậm.
- UI hiển thị `reconnecting`/`stale` khi stream đứt; bộ nhớ chart bị giới hạn.
- Khi PostgreSQL quay lại, worker replay buffer và không tạo bản ghi trùng `messageId`.
- Toàn bộ thời gian trong event, database và chart dựa trên UTC epoch milliseconds.

---

Tài liệu này là điểm khởi đầu của repo. Bất kỳ thay đổi nào phá vỡ hợp đồng event, semantics cảnh báo hoặc chính sách dữ liệu phải đi kèm ADR và cập nhật tests.
