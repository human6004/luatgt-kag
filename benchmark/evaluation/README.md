# Kết quả thực nghiệm

Runner mặc định ghi kết quả vào thư mục này. Mỗi lần chạy trực tiếp tạo một
cặp CSV phản hồi và JSON checkpoint. Giữ hai tệp cạnh nhau để chấm lại hoặc
tiếp tục một lần chạy bị gián đoạn.

Bước chấm offline tạo CSV đánh giá và phiếu Correctness JSON mới. Điền phiếu
theo rubric khi đã xác nhận từng lượt. Bước tổng hợp và báo cáo tạo JSON và
Markdown từ kết quả đánh giá. Một lần chấm lại offline vẫn thuộc lần chạy
đã tạo phản hồi gốc.

Có thể đặt `--output-dir` ngoài repo. Xem [hướng dẫn chạy](../runner/run_guild.md)
và [định nghĩa chỉ số](../docs/definition.md).
