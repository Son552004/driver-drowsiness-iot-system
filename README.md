# Driver Drowsiness & Health Monitoring IoT System

> Hệ thống IoT hỗ trợ giám sát trạng thái tài xế theo thời gian thực, kết hợp cảm biến nhịp tim/SpO₂, mô hình nhận diện buồn ngủ bằng YOLO, ứng dụng di động và cảnh báo trên thiết bị ESP32.

[![React Native](https://img.shields.io/badge/React_Native-0.84-61DAFB?logo=react)](mobile-app)
[![Node.js](https://img.shields.io/badge/Node.js-Express-339933?logo=node.js)](backend-server)
[![ESP32](https://img.shields.io/badge/ESP32-PlatformIO-E7352C?logo=espressif)](esp32-firmware)
[![YOLO](https://img.shields.io/badge/AI-Ultralytics_YOLO-111F68)](ai-service)

## Tổng quan

Dự án xây dựng một luồng giám sát khép kín:

1. **ESP32 + MAX30100** đọc nhịp tim và SpO₂, lọc nhiễu bằng moving average/Kalman rồi gửi dữ liệu qua MQTT over TLS.
2. **Mô hình YOLO** được huấn luyện để phân loại trạng thái tỉnh táo/buồn ngủ từ camera.
3. **Backend Node.js** hợp nhất dữ liệu cảm biến và kết quả AI, đánh giá mức cảnh báo, lưu lịch sử vào MongoDB và truyền dữ liệu thời gian thực bằng Socket.IO.
4. **Ứng dụng React Native** hiển thị dashboard, lịch sử, trạng thái kết nối và gửi lệnh điều khiển thiết bị.
5. Khi phát hiện nguy hiểm, backend gửi lệnh qua MQTT để ESP32 kích hoạt còi cảnh báo.

## Kiến trúc hệ thống

```mermaid
flowchart LR
    Camera[Camera] --> AI[YOLO drowsiness detection]
    AI -->|HTTP alert result| API[Node.js / Express API]
    Sensor[MAX30100] --> ESP[ESP32 firmware]
    ESP -->|MQTT/TLS: BPM, SpO₂| Broker[HiveMQ broker]
    Broker --> API
    API --> DB[(MongoDB Atlas)]
    API -->|Socket.IO| App[React Native app]
    App -->|REST + device command| API
    API -->|MQTT command| Broker
    Broker -->|Alert on/off| ESP
    ESP --> Buzzer[Buzzer warning]
```

## Thành phần

| Thư mục | Vai trò | Công nghệ chính |
| --- | --- | --- |
| [`mobile-app`](mobile-app) | Đăng ký/đăng nhập, dashboard thời gian thực, lịch sử dữ liệu và cấu hình thiết bị | React Native, Socket.IO Client, AsyncStorage |
| [`backend-server`](backend-server) | REST API, JWT authentication, xử lý cảnh báo, MQTT bridge, lưu dữ liệu và realtime gateway | Node.js, Express, MongoDB/Mongoose, MQTT, Socket.IO |
| [`esp32-firmware`](esp32-firmware) | Đọc/lọc dữ liệu MAX30100, Wi-Fi provisioning, MQTT telemetry và điều khiển còi | ESP32, PlatformIO, FreeRTOS, ArduinoJson, PubSubClient |
| [`ai-service`](ai-service) | Tải dataset, huấn luyện và suy luận trạng thái buồn ngủ | Python, Ultralytics YOLO, PyTorch |

## Điểm nổi bật kỹ thuật

- Xử lý realtime xuyên suốt từ phần cứng đến mobile bằng MQTT và Socket.IO.
- Tách tác vụ ESP32 trên hai core FreeRTOS: đọc cảm biến và xử lý mạng.
- Lọc moving average kết hợp Kalman nhằm ổn định BPM/SpO₂.
- Chống cảnh báo giả bằng ngưỡng confidence và số lần phát hiện buồn ngủ liên tiếp.
- REST API có xác thực JWT; mật khẩu người dùng được băm bằng bcrypt.
- Dữ liệu MongoDB tự hết hạn sau 30 ngày và được ghi theo batch.
- Luồng lệnh hai chiều có command ID, ACK và timeout.
- Credential được tách khỏi source code bằng `.env` và `secrets.h`.

## Chạy dự án

### 1. Backend

Yêu cầu Node.js và một MongoDB database/HiveMQ broker.

```bash
cd backend-server
npm install
cp .env.example .env
# Điền giá trị thật vào .env
npm start
```

Server mặc định chạy tại `http://localhost:3000`.

### 2. Mobile app

```bash
cd mobile-app
npm install
npm run android
```

Địa chỉ backend được khai báo trong `mobile-app/src/constants/theme.js`. Khi chạy local, thay `SERVER_URL` bằng địa chỉ IP LAN của máy chạy backend.

### 3. ESP32 firmware

```bash
cd esp32-firmware
cp include/secrets.example.h include/secrets.h
# Điền thông tin HiveMQ vào include/secrets.h
pio run
pio run --target upload
pio device monitor
```

Phần cứng tham chiếu:

- ESP32 development board
- Cảm biến MAX30100
- Còi/buzzer nối chân GPIO 25
- Nút BOOT tại GPIO 0

Lần thiết lập đầu tiên, ESP32 mở access point `ThietBi_YTe_01`; ứng dụng gửi Wi-Fi và user ID tới thiết bị qua địa chỉ `192.168.4.1`.

### 4. AI

```bash
cd ai-service
python -m venv .venv
# Windows: .venv\Scripts\activate
pip install -r requirements.txt
python train.py
python predict.py --source 0
```

Có thể truyền ảnh, video, webcam hoặc URL stream vào `--source`. Checkpoint mặc định là `best.pt` mới nhất trong `drowsy_runs`.

## API chính

| Method | Endpoint | Mục đích |
| --- | --- | --- |
| `POST` | `/api/register` | Đăng ký tài khoản |
| `POST` | `/api/login` | Đăng nhập và nhận JWT |
| `POST` | `/api/data` | Nhận dữ liệu BPM/SpO₂ |
| `POST` | `/api/ai/drowsiness-alert` | Nhận kết quả nhận diện từ AI |
| `GET` | `/api/history/:userId` | Lấy lịch sử theo trang |
| `DELETE` | `/api/history/delete-range` | Xóa dữ liệu theo khoảng thời gian |
| `POST` | `/api/device/control` | Gửi lệnh tới ESP32 |

## Kết quả huấn luyện AI

Repository giữ lại checkpoint và báo cáo huấn luyện để có thể đánh giá/tiếp tục thử nghiệm.

![Training results](ai-service/drowsy_runs/exp1-2/results.png)

## Nguồn mã đã hợp nhất

Monorepo này hợp nhất bốn repository ban đầu tại thời điểm tạo portfolio:

- [Son552004/AppIoT](https://github.com/Son552004/AppIoT) — mobile app
- [Son552004/Server](https://github.com/Son552004/Server) — backend
- [Son552004/ESP32](https://github.com/Son552004/ESP32) — firmware
- [Son552004/AI](https://github.com/Son552004/AI) — AI training/inference

## Lưu ý

Đây là prototype phục vụ học tập/nghiên cứu, không phải thiết bị y tế được chứng nhận. Không sử dụng kết quả của hệ thống làm cơ sở duy nhất cho quyết định liên quan đến sức khỏe hoặc an toàn.

---

Developed by [Son552004](https://github.com/Son552004).
