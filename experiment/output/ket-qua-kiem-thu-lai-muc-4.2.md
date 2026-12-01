# Kết quả kiểm thử lại mục 4.2 sau khi sửa lỗi

Lượt chạy từ **14:34:11 đến 14:35:53 ngày 29/11/2026**, giờ Việt Nam. Playwright chạy đủ 15 ca với vai trò USER. WebApp chính và WebApp fixture cùng dùng image backend `d265c83ccdd1` và frontend `bce78e8c315b` vừa dựng từ source đã sửa.

| Chỉ số | Trước khi sửa | Sau khi sửa |
|---|---:|---:|
| Tỷ lệ thực thi | 15/15 (100%) | 15/15 (100%) |
| Tỷ lệ đạt | 11/15 (73,3%) | 15/15 (100%) |
| Số ca không đạt | 4 | 0 |
| Số ca bị chặn | 0 | 0 |

Độ phủ sau khi sửa: Chat 5/5, biển báo 3/3, luyện tập 3/3 và thi thử 4/4. Kiểm thử Chat của frontend đạt 32/32.

| ID test case | Kết quả thực tế sau khi sửa | So sánh |
|---|---|---|
| CHAT-05 | Khi KAG fixture trả lỗi, trạng thái được lưu là `UNAVAILABLE` và lượt hỏi hiển thị “Dịch vụ chưa khả dụng”. | Khớp thông báo mong đợi. |
| EXAM-01 | Bắt đầu đề thử ba câu và đồng hồ đếm ngược hoạt động. | Khớp cấu hình đề và trạng thái bắt đầu. |
| EXAM-02 | Nộp bài đúng cả ba câu, giao diện hiển thị 3/3 và Đạt. | Khớp điểm và trạng thái. |
| EXAM-03 | Nộp bài đúng 2/3 nhưng sai câu điểm liệt, giao diện hiển thị Không đạt. | Khớp quy tắc câu điểm liệt. |
| EXAM-04 | Mở lại bài đã nộp qua lịch sử. Điểm, trạng thái và lựa chọn khớp dữ liệu đã lưu. | Khớp cả lần chạy lại trên luồng chuẩn. |

Backend chuẩn hóa giá trị `LocalDateTime` của MySQL sang thời điểm UTC ở lớp đọc dữ liệu. Frontend dùng nhãn của trạng thái `UNAVAILABLE` đã xác nhận từ backend cho lượt Chat.

Bằng chứng: [15 ca và kết quả từng ca](webapp-e2e-2026-11-29T07-34-11-778Z.md), [dữ liệu JSON](webapp-e2e-2026-11-29T07-34-11-778Z.json), [kết quả trước khi sửa](ket-qua-muc-4.2.md).
