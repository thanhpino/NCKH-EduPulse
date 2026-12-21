# EduPulse — Hợp Đồng Giao Tiếp Nội Bộ & UI (Phase 0 Contract v1.0.0)

Tài liệu này khóa chuẩn dữ liệu giữa **3 nhánh phát triển song song**:
- **Nhánh A (Lâm Vĩ Hoằng):** Context Engine + Queue X + Internal APIs
- **Nhánh B (`thanhpino2` — Trương Minh Thành):** Study Advisor Orchestrator + Guardrails + Groq
- **Nhánh UI (`feature/chatbot-ui` — Lâm Tấn Đạt):** Chatbot Widget + Nút xác nhận hành động

---

## 1. Bảo mật gọi nội bộ (`/internal/*`)
- Toàn bộ endpoint nội bộ giữa `capacity-advisor` (Nhánh B) và `traffic-gateway` / Context Engine (Nhánh A) **bắt buộc** đi kèm HTTP Header:
  ```text
  X-Internal-Service-Token: <process.env.INTERNAL_SERVICE_SECRET>
  ```
- Thiếu hoặc sai token -> trả `401 Unauthorized` 

---

## 2. Danh sách Internal Endpoints (Nhánh A cung cấp -> Nhánh B gọi)

| Method | Endpoint | Mô tả |
| :---: | :--- | :--- |
| `GET` | `/internal/context/:studentId/static` | Trả về `{ schemaVersion, contextStatus, isStale, generatedAt, missingReasons?, staticContext }` |
| `GET` | `/internal/context/:studentId/live-snapshot` | Trả về `{ fetchedAt, systemPhase, coursesLive[] }` (kèm `forecast` tùy chọn, có thể `null`) |
| `POST` | `/internal/context/:studentId/execute-intent` | Thực thi `intentCode` khi bấm Hint Chip (tất định, không qua LLM) |
| `POST` | `/internal/context/:studentId/simulate-schedule` | Chạy `Extended Conflict Matrix` + `Anti-Herd Balancer` cho `candidateCourseIds[]` |

---

## 3. Danh sách Public Endpoints cho UI Chatbot (Nhánh B cung cấp -> Đạt gọi)

| Method | Endpoint | Request Body | Response chính |
| :---: | :--- | :--- | :--- |
| `GET` | `/api/study-advisor/summary` | *(Lấy `studentId` từ phiên đăng nhập)* | `{ contextStatus, greeting, personaBanner, chips[] }` |
| `POST` | `/api/study-advisor/intent` | `{ intentCode, params? }` | `{ intentCode, reply, source, chips[], proposedActions[] }` |
| `POST` | `/api/study-advisor/chat` | `{ message }` *(tối đa 400 ký tự)* | `{ intentCategory, reply, isFallback, inputLockedSeconds, chips[], proposedActions[] }` |

---

## 4. Kiểm thử Hợp đồng (Chạy trước khi code & trước khi merge)

Chạy lệnh sau để kiểm tra 7 file trong `fixtures/` khớp 100% với `contracts/advisor-contract.v1.json`:

```bash
node scripts/validate-advisor-contract.js
```
