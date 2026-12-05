# 0001. Phục hồi cảnh báo trong bản MVP

Cảnh báo mới và mức nguy cấp được phát ngay. Với cùng một cảnh báo đang mở, API cập nhật số lần xuất hiện và gửi tối đa một lần cập nhật mỗi 5 giây. Đóng hoặc hạ mức cần có mẫu tiếp theo xác nhận tình trạng đã hạ trong ít nhất 2 giây. Nếu cùng điều kiện xuất hiện lại trước đó, cảnh báo giữ nguyên ID.

API giữ 128 sự kiện cảnh báo gần nhất trong bộ nhớ. Dashboard gửi ID sự kiện cuối khi kết nối lại. Snapshot mang theo các sự kiện còn giữ được và cờ cho biết đoạn phát lại có đầy đủ hay không. Dashboard hợp nhất theo ID cảnh báo và ưu tiên trạng thái trong snapshot. Danh sách giao diện vẫn giới hạn 8 cảnh báo mỗi cảm biến.

Khi client nhận chậm, API có thể bỏ qua điểm đo đang chờ. Nếu không thể gửi trạng thái hoặc cảnh báo kịp thời, API yêu cầu kết nối lại bằng cách đóng socket. Snapshot phục hồi biểu đồ và các cảnh báo gần nhất. Nhật ký 128 sự kiện được tạo lại khi API khởi động. Ở chế độ lưu trữ, PostgreSQL giữ bản ghi cảnh báo và Redis giữ các thay đổi đang chờ ghi.
