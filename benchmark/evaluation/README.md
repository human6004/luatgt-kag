# Kết quả thực nghiệm

Chạy mỗi LLM với một `--output-dir` riêng, dùng cùng thư mục cho bước 2–5.

```text
evaluation/
├── gpt-sol-6.2/
├── claude-sonnet-5.5/
├── claude-opus-5.5/
└── deepseek/
```

Tên thư mục là nhãn do người thực nghiệm chọn. Runner tạo thư mục nếu cần.
Mỗi lần chạy tạo CSV phản hồi và JSON checkpoint. Giữ hai tệp cạnh nhau để
chấm lại hoặc tiếp tục đúng checkpoint với cùng LLM.

Bước chấm offline tạo CSV đánh giá và phiếu Correctness JSON mới. Điền phiếu
theo rubric khi đã xác nhận từng lượt. Bước tổng hợp và báo cáo tạo JSON và
Markdown từ kết quả đánh giá. Một lần chấm lại offline vẫn thuộc lần chạy
đã tạo phản hồi gốc.

Git bỏ qua các thư mục và tệp kết quả.

Có thể đặt `--output-dir` ngoài repo. Xem [hướng dẫn chạy](../runner/run_guild.md)
và [định nghĩa chỉ số](../docs/definition.md).
