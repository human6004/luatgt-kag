# Kết quả kiểm thử hệ thống mục 4.2

Ngày 29/11/2026, giờ Việt Nam. Bộ kiểm thử dùng Playwright Chromium với tài khoản có vai trò USER. Hai lượt thực thi được tổng hợp theo ID. Lượt đầu chạy cả 15 ca, trong đó EXAM-04 bị chặn khi chuẩn bị bài thi qua API. Lượt bổ sung chạy riêng EXAM-04 với bài đã nộp được chuẩn bị sẵn trong MySQL fixture.

- **Tỷ lệ thực thi:** 15/15 (100%).
- **Tỷ lệ đạt:** 11/15 (73,3%). Có 4 ca không đạt và 0 ca còn bị chặn.
- **Độ phủ kịch bản:** Chat 5/5, biển báo 3/3, luyện tập 3/3 và thi thử 4/4.

CHAT-01 đến CHAT-03 chạy trên WebApp cục bộ cổng `8081` và KAG thật. Các ca còn lại chạy trên WebApp fixture cổng `18081`, với MySQL và Redis riêng. CHAT-04 và CHAT-05 sử dụng phản hồi KAG tổng hợp để tái tạo chậm và lỗi. Hai môi trường sử dụng cùng image backend `6eacc64cd212` và frontend `e7abbbaa0180` có sẵn trên máy. Phiên bản source tương ứng với hai image chưa được xác minh bằng bản dựng mới.

| ID test case | Kết quả thực tế | So sánh |
|---|---|---|
| CHAT-01 | Lượt chuyển từ đang xử lý sang `ANSWERED`. Câu trả lời xuất hiện trên giao diện và trong lịch sử. | Khớp trạng thái và nội dung. |
| CHAT-02 | Mở được đúng văn bản và đoạn chuẩn về P.102. | Khớp định danh và nguyên văn. |
| CHAT-03 | Nội dung hội thoại giữ nguyên sau khi tải lại. Không có yêu cầu Chat mới. | Khớp lịch sử đã lưu. |
| CHAT-04 | Sau khi bấm Dừng, ca thử nhả phản hồi đã giữ. Sau khi tải lại, lượt vẫn `CANCELLED`, không có câu trả lời hoặc trích dẫn. | Khớp trạng thái dừng. |
| CHAT-05 | Lượt được lưu `UNAVAILABLE`. Giao diện hiện “Trợ lý chưa xử lý xong câu hỏi. Bạn có thể thử lại hoặc hỏi cụ thể hơn.” | Không khớp nội dung thông báo “Dịch vụ chưa khả dụng”. |
| SIGN-01 | Tìm theo mã hiển thị biển P.102. | Khớp kết quả tìm kiếm. |
| SIGN-02 | Từ khóa không khớp làm hiện thông báo rỗng và xóa danh sách kết quả trước. | Khớp trạng thái không có kết quả. |
| SIGN-03 | Chi tiết hiện đúng mã, tên và mô tả của biển P.102. | Khớp dữ liệu công bố. |
| PRACTICE-01 | Phương án đúng được đánh dấu đúng. | Khớp đáp án chuẩn. |
| PRACTICE-02 | Phương án sai được đánh dấu sai. Đáp án đúng và lời giải thích được hiển thị. | Khớp dữ liệu chuẩn. |
| PRACTICE-03 | Quay lại câu đầu vẫn thấy kết quả và số câu đã trả lời là một. | Khớp trạng thái khi điều hướng. |
| EXAM-01 | Bấm Bắt đầu thi làm `POST /api/exams` trả HTTP 500. | Không khớp. Chưa vào được màn hình làm bài. |
| EXAM-02 | `POST /api/exams` trả HTTP 500 ngay ở bước bắt đầu. | Không khớp luồng đầu cuối. Chưa tới bước nộp để chấm điểm. |
| EXAM-03 | `POST /api/exams` trả HTTP 500 ngay ở bước bắt đầu. | Không khớp luồng đầu cuối. Chưa tới bước kiểm tra câu điểm liệt. |
| EXAM-04 | Mở được bài đã nộp chuẩn bị sẵn. Điểm, trạng thái và các lựa chọn khớp bản ghi. | Khớp kết quả và lựa chọn đã lưu. |

Log backend fixture ghi `DateTimeParseException` tại `LearningService.catalogView` dòng 170. Giá trị thời điểm hết hạn đọc từ MySQL có dạng `2026-11-29T06:48:51.093469`, thiếu offset mà `Instant.parse` yêu cầu. Lỗi xảy ra trước khi các ca EXAM-02 và EXAM-03 đến bước nộp bài.

Bằng chứng: [lượt chạy toàn bộ](webapp-e2e-2026-11-29T06-45-10-337Z.json) và [lượt bổ sung EXAM-04](webapp-e2e-2026-11-29T06-47-41-475Z.json). Các tệp khác là kết quả từng lượt chạy trong lúc chuẩn bị môi trường và kiểm tra bộ chạy.
