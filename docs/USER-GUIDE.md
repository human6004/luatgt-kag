# Sử dụng LuậtGT

Mở [WebApp](http://127.0.0.1:8081) hoặc địa chỉ người vận hành cấp. Cài lần đầu: [INSTALL](INSTALL.md). Nâng phiên bản: [UPDATE](UPDATE.md).

- **Người dùng (USER):** hỏi luật, học biển báo, ôn và thi thử.
- **Quản lý nội dung (ADMIN/POLICE):** nhập, kiểm duyệt, xuất bản và xử lý phản hồi.
- **Quản trị hệ thống (ADMIN):** quản lý tài khoản, model, Builder và hạ tầng.

## Đăng nhập

1. Người dùng mới chọn **Chưa có tài khoản? Đăng ký**, nhập họ tên, email và mật khẩu từ 12 ký tự, tối đa 72 byte UTF-8.
2. Bấm **Tạo tài khoản**, hoặc đăng nhập bằng tài khoản có sẵn. Tài khoản quản trị do người vận hành cấp; không đăng ký ADMIN công khai.

USER vào trang hỏi luật, ADMIN vào **Tổng quan**, POLICE vào **Văn bản quy định**. Phiên hết hạn sau 5 giờ không hoạt động; phiên được gia hạn khi bạn thao tác trên WebApp hoặc khi trang Đồ thị đang cập nhật tiến độ của lượt dựng KAG còn chạy. Khi phiên hết hạn, đăng nhập lại. Đăng xuất qua menu tài khoản.

## USER — Hỏi luật

1. Mở **Trò chuyện với trợ lý**, nhập câu hỏi tối đa 4.000 ký tự rồi **Gửi** hoặc Enter. Shift+Enter để xuống dòng.
2. Hỏi tiếp trong cùng cuộc trò chuyện để trợ lý dùng ngữ cảnh trước đó. Dòng **Hiểu là** hiện khi trợ lý diễn giải lại câu hỏi. Bấm **Cuộc trò chuyện mới** để bắt đầu chủ đề riêng.
3. Bấm mã trích dẫn để mở **Nguồn trích dẫn**. Khi có liên kết, **Bản gốc** mở văn bản nguồn. Trích dẫn từ đồ thị giữ đoạn đã lưu sau khi đổi đồ thị. Nếu không tìm được vị trí trong toàn văn, giao diện hiện đoạn đã lưu.

- **Lịch sử câu hỏi** cho phép mở, đổi tên hoặc xóa cuộc trò chuyện. Tìm kiếm chỉ xét lịch sử đã tải. Bấm **Tải thêm** để tìm các cuộc trò chuyện cũ hơn.
- Bấm **Dừng** khi đang tra cứu và đợi thông báo xác nhận. Khi mất mạng hoặc tải lại trang, kiểm lịch sử trước khi gửi lại. Nhà cung cấp có thể vẫn tính phí cho yêu cầu đã nhận.
- Khi trợ lý hỏi lại, bổ sung thông tin trong cùng cuộc trò chuyện. Khi nguồn chưa đủ hoặc dịch vụ lỗi, chưa có kết luận để áp dụng. Đối chiếu với văn bản chính thức trước khi sử dụng.

## USER — Học biển báo

1. Mở **Thư viện biển báo**, tìm theo mã, tên hoặc nhóm.
2. Chọn thẻ biển để đọc nội dung và nguồn.
3. **Hỏi trợ lý KAG về biển này** điền sẵn câu hỏi. Bấm **Gửi** khi trợ lý sẵn sàng.

Danh sách lấy từ nội dung đã xuất bản. Danh sách rỗng không khẳng định không có quy định. UI hiện chưa có trang tra cứu mức phạt riêng; liên kết mức phạt theo biển chưa được nạp.

## USER — Ôn và thi thử

Mở **Ôn thi theo chương**, chọn bộ câu hỏi rồi **Tiếp tục học** hoặc **Ôn tập lại**. Chọn đáp án để chấm ngay, đọc giải thích rồi bấm **Câu tiếp theo**. Hệ thống lưu tiến độ.

Mở **Thi thử sát hạch**, chọn bộ và **Hạng thi** rồi bấm **Bắt đầu thi**. Hệ thống dùng quy tắc đang hiệu lực để chọn câu đã xuất bản, đặt thời gian, ngưỡng đạt và điều kiện điểm liệt.

Chọn đáp án rồi **Nộp bài** và xác nhận. Khi rời bài thi để sang trang khác trong WebApp, chọn **Làm tiếp** hoặc **Bỏ bài và rời**; xác nhận bỏ bài sẽ xóa đáp án và bài đang làm. Xem điểm, lời giải và các câu sai. Trong **Lịch sử thi**, bấm **Xem bài** để mở bài đã nộp.

## ADMIN/POLICE — Nội dung

### Nhập, kiểm duyệt và xuất bản

1. Vào **Văn bản quy định** để sửa bản nháp trong tab **Văn bản**, **Điều khoản** hoặc **Biển báo**. Câu hỏi nằm ở **Quản lý đề thi GPLX → Ngân hàng câu hỏi**.
2. Đối chiếu nguồn, ngày áp dụng và đánh dấu đã kiểm duyệt. Văn bản cần đủ các trường bắt buộc khi xuất bản. Đính kèm PDF nguồn để đối chiếu trước khi xuất bản. Với câu hỏi, kiểm đáp án, điểm liệt và ảnh PNG/JPEG nếu câu yêu cầu ảnh.
3. Bấm **Xuất bản** hoặc chọn các bản ghi để duyệt và xuất bản hàng loạt. Dùng **Ngừng xuất bản** hoặc **Hủy xuất bản** để gỡ nội dung khỏi phạm vi người dùng thấy.

Xuất bản trên WebApp không tự cập nhật graph KAG. Nguồn chatbot phải khớp bộ nguồn phục vụ đã cấu hình.

### Nhập nhiều bản ghi

1. Với văn bản, điều khoản và biển báo, chọn đúng tab trong **Văn bản quy định → Nhập hàng loạt**. Nhập văn bản trước điều khoản. Điều khoản cần `doc_id` khớp và đơn vị cha thuộc cùng văn bản.
2. Với câu hỏi, tạo hai bộ riêng tại **Quản lý đề thi GPLX → Bộ câu hỏi**. Mở **Ngân hàng câu hỏi → Nhập CSV/JSON & ZIP ảnh**, chọn bộ đích. Chỉ số đáp án JSON bắt đầu từ 0, còn CSV/XLSX dùng 1–4. Mỗi gói có bản nháp và ZIP ảnh. [Bộ 250 câu](../WebApp/docs/250/) · [Bộ 600 câu](../WebApp/docs/600/)
3. Xem trước kết quả rồi xác nhận nhập bản nháp. Với câu hỏi và biển báo, ghép ZIP ảnh theo mã sau khi nhập và kiểm danh sách ảnh chưa khớp.
4. Vào **Quy tắc đề thi** để cấu hình theo bộ, hạng và thời kỳ. Tổng câu thường theo chương cộng câu điểm liệt phải bằng tổng số câu. Khi đổi thời kỳ, kết thúc quy tắc cũ rồi tạo quy tắc mới. Bài đã thi giữ quy tắc và phiên bản câu hỏi cũ.

Câu hỏi đã dùng trong lượt luyện hoặc thi được lưu theo phiên bản. Khi cần sửa nội dung đã khóa, chọn bộ đích mới trong màn chỉnh sửa. Bộ câu hỏi có dữ liệu hoặc quy tắc đã dùng để thi sẽ bị chặn xóa theo ràng buộc tương ứng.

### Xử lý phản hồi chat

Vào **Người dùng → Lịch sử trò chuyện** để xem phản hồi đã ghi nhận, ghi chú và đánh dấu đã xử lý. POLICE vào thẳng trang **Lịch sử trò chuyện** từ mục **Người dùng**. Danh sách chỉ hiển thị lượt hỏi được báo sai, thiếu căn cứ hoặc lỗi thời.

## ADMIN — Tài khoản

Mở **Người dùng**, tìm tài khoản rồi đổi vai trò **Người học/Cảnh sát** hoặc bật/khóa trạng thái. Thay đổi được lưu ở backend; đổi quyền thu hồi phiên cũ, người đó cần đăng nhập lại.

Để ngừng sử dụng tài khoản, tắt **Kích hoạt**; hệ thống thu hồi phiên hiện có và giữ dữ liệu. Tài khoản ADMIN dùng cơ chế khởi tạo riêng, không đổi vai trò/khóa tại đây.

## ADMIN — KAG và hạ tầng

### Cấu hình model

Mở **Trợ lý → Mô hình & khóa API**. Cấu hình riêng **mô hình biểu diễn vectơ** (Embedding) và **mô hình trả lời** (Chat).

1. Điền **Địa chỉ kết nối**, **Tên mô hình** và **Khóa API**. Địa chỉ dùng API OpenAI-compatible, thường kết thúc bằng `/v1`. Để trống khóa khi muốn giữ khóa đã lưu.
2. Bấm **Lưu**, rồi dùng nút **Kiểm tra** của mô hình tương ứng. Kiểm kết nối có thể phát sinh phí.
3. Sau khi kiểm thành công, bấm **Áp dụng** nếu cần đổi mô hình trên đồ thị đang phục vụ. Đồ thị và mô hình phải tương thích. Builder chỉ cần mô hình biểu diễn vectơ đã lưu và kiểm thành công.

Nếu địa chỉ bị chặn, kiểm với người vận hành. [Chính sách kết nối](../docker/README.md#provider-cho-openspg)

### Mặc định truy xuất cho Chat

Trong **Trợ lý → Đồ thị**, mở **Tùy chọn tìm kiếm** để chỉnh số kết quả nguồn và bật hoặc tắt tìm nội dung liên quan. **Lưu** giữ thay đổi, **Áp dụng** dùng cho lượt hỏi tiếp theo, **Khôi phục** dùng cấu hình trước.

### Builder và xem graph

**Dữ liệu nguồn KAG** cho xem dữ liệu đi kèm. **Cấu trúc dữ liệu** hiển thị schema của LuậtGT.

1. Chuẩn bị project OpenSPG và mô hình biểu diễn vectơ. Mở **Trợ lý → Đồ thị → + Dựng đồ thị mới**, chọn đích trống và phạm vi rồi **Xác nhận dựng**. [Hướng dẫn Builder](runner.md)
2. Khi đã dựng xong, bấm **Xem** để kiểm phạm vi và nguồn của phiên. Có thể dùng **Thử tìm kiếm → Thử truy xuất** để xem nguồn trong đồ thị đó. Tác vụ thử có thể tính phí Embedding.
3. Bấm **Dùng cho trợ lý** ở đúng dòng và **Xác nhận dùng cho trợ lý**. Sau khi hệ thống báo **Đang dùng cho trợ lý** và sẵn sàng, mở trang hỏi luật. Nếu mất phản hồi khi chuyển, tải lại trạng thái trước khi thử lại.

Đồ thị dựng từ dataset dùng bản nguồn đi kèm. Đồ thị phục vụ theo release legacy vẫn kiểm nội dung đã xuất bản trong WebApp. [Điều kiện kích hoạt](runner.md#chọn-graph-phục-vụ-truy-xuấtchat)

### Chia sẻ đồ thị

Tại **Trợ lý → Đồ thị**, bấm **Xuất gói** trên phiên đủ điều kiện. Chép ZIP vào thư mục `graph-packages` của máy nhận, rồi dùng **+ Nhập từ gói** và chọn đồ thị trống. Gói cần khớp bộ nguồn, mô hình biểu diễn vectơ và số chiều. [Nhập từ gói](runner.md#nhập-từ-gói)

### Kiểm kết nối và thử truy xuất

1. Mở **Kết nối & chẩn đoán → Kiểm tra lại**. Kết nối API được chưa chứng minh khả năng trả lời luật.
2. Thử graph đang chọn tại **Trợ lý → Đồ thị → Xem → Thử tìm kiếm**. Công cụ thử graph đang phục vụ vẫn có trong phần nâng cao của trang chẩn đoán.
3. Đọc nguồn, điểm và quan hệ được trả về. Đây chưa phải kết luận luật và không đổi mặc định Chat.

Trong **Đánh giá chất lượng**, chọn bộ câu hỏi, đồ thị đã đạt và chế độ truy xuất, trả lời hoặc cả hai. **Chạy đánh giá** có thể tính phí mô hình. **Chưa đo** nghĩa là chưa có số liệu phù hợp. [Đánh giá KAG](../benchmark/README.md)
