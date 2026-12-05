# Benchmark chính thức LuậtGT-KAG

Benchmark đo chất lượng trả lời câu hỏi pháp luật giao thông của chatbot WebApp.
Tập chuẩn có 100 lượt hỏi thuộc C1–C7. Hai bản CSV và JSON chứa cùng 12 trường,
gồm câu hỏi, ngữ cảnh, hành vi kỳ vọng, đáp án, ý bắt buộc và căn cứ pháp luật.

- [Bộ dữ liệu CSV](../data/benchmark.csv) và [JSON](../data/benchmark.json).
- [Định nghĩa, tám chỉ số và rubric Correctness](definition.md).
- [Hướng dẫn kiểm dữ liệu, chạy, chấm và xuất báo cáo](../runner/run_guild.md).
- [Khu vực kết quả thực nghiệm](../evaluation/README.md).

## Bộ chuẩn đóng băng

Mốc pháp luật tham chiếu là **27/11/2026**. Bộ câu hỏi, hành vi kỳ vọng, đáp án,
ý bắt buộc, căn cứ và phương pháp chấm được chốt sau rà soát và kiểm định.
Mã nội dung do validator tính trên các bản ghi chuẩn hóa theo thứ tự:

```text
b1eaaaf8e677f07a393854c3c0602e3856d0a5a7a28a7e7dac97d57332050846
```

Mã trên phản ánh lần đồng bộ `gold_evidence` của 13 câu từ CSV sang JSON.
Câu hỏi, đáp án, ý bắt buộc và hành vi kỳ vọng được giữ theo bộ trước đó.

Đối chiếu mã này trước mỗi lần thực nghiệm. Dùng điểm để cải thiện hệ thống
KAG. Chỉ sửa bộ chuẩn khi có lỗi khách quan kèm bằng chứng hoặc khi cập nhật
phạm vi pháp luật. Ghi nhận thay đổi trước khi dùng lại benchmark và chỉ so
sánh điểm giữa các lần có điều kiện tương đương. Đánh giá khả năng tổng quát
hóa cần một tập câu hỏi độc lập đã được giữ riêng khi tinh chỉnh hệ thống.

Kết quả đã công bố nằm trong [khu vực kết quả thực nghiệm](../evaluation/).
Hồ sơ rà soát và đối chứng được lưu cùng bản sao lưu của người vận hành.
