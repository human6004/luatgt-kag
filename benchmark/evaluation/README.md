# Kết quả thực nghiệm

## Kết quả benchmark cuối cùng

Các điểm dưới đây dùng bộ chuẩn 100 câu và mốc pháp luật **27/11/2026**.

| Model | Citation Precision | Citation Recall | Behavior Accuracy | API Success Rate | Độ trễ P50 / P95 |
|---|---:|---:|---:|---:|---:|
| [Claude Opus 5.5](claude-opus-5.5/) | 62,80% (157/250) | 86,13% (118/137) | 97,00% (97/100) | 100% (100/100) | 31,36 s / 44,12 s |
| [Claude Sonnet 5.5](claude-sonnet-5.5/) | 50,16% (158/315) | 80,29% (110/137) | 95,00% (95/100) | 100% (100/100) | 27,74 s / 36,66 s |
| [GPT Sol 6.2](gpt-sol-6.2/) | 75,93% (123/162) | 83,21% (114/137) | 95,00% (95/100) | 100% (100/100) | 33,46 s / 60,57 s |
| [Qwen 3.5 4B Local](qwen3.5-4b-local/) | 94,74% (18/19) | 66,67% (14/21) | 80,00% (12/15) | 15,31% (15/98) | 49,60 s / 163,33 s |

Kết quả Opus, Sonnet và Sol có sử dụng phản hồi từ các lượt chạy bổ sung.
Correctness đang chờ người chấm. Mẫu số cho biết số lượt, trích dẫn hoặc nhóm
căn cứ đủ điều kiện tính ở từng chỉ số. Qwen chỉ có 15 lượt quan sát được hành vi.

[DeepSeek](deepseek/) có CSV và checkpoint tại thời điểm đã ghi 48/100 lượt,
trong đó 47 lượt đã kết thúc. Điểm tổng sẽ được tính khi lượt chạy hoàn tất.

## Lưu kết quả cục bộ

Chạy mỗi LLM với một `--output-dir` riêng, dùng cùng thư mục cho bước 2–5.

```text
evaluation/
├── gpt-sol-6.2/
├── claude-sonnet-5.5/
├── claude-opus-5.5/
├── deepseek/
└── qwen3.5-4b-local/
```

Tên thư mục là nhãn do người thực nghiệm chọn. Runner tạo thư mục nếu cần.
Mỗi lần chạy tạo CSV phản hồi và JSON checkpoint. Giữ hai tệp cạnh nhau để
chấm lại hoặc tiếp tục đúng checkpoint với cùng LLM.

Bước chấm offline tạo CSV đánh giá và phiếu Correctness JSON mới. Điền phiếu
theo rubric khi đã xác nhận từng lượt. Bước tổng hợp và báo cáo tạo JSON và
Markdown từ kết quả đánh giá. Một lần chấm lại offline vẫn thuộc lần chạy
đã tạo phản hồi gốc.

Các bộ kết quả đã công bố nằm trong từng thư mục model. Git bỏ qua tệp chạy
mới theo mặc định. Lưu lượt chạy thử và bản sao lưu ở thư mục riêng.

Sau khi clone, chạy lệnh từ thư mục gốc repo. Có thể chấm lại từ CSV và checkpoint
đã công bố ở bước 3–5. Để dùng cùng bộ chuẩn cho Sol, truyền thêm
`--dataset benchmark/data/benchmark.csv` ở bước 3. Khi chạy lần mới, dùng `.env`
của máy đang chạy WebApp. Nếu WebApp dùng địa chỉ khác, chỉnh `base_url` trong
[cấu hình runner](../runner/config.json).

Có thể đặt `--output-dir` ngoài repo. Xem [hướng dẫn chạy](../runner/run_guild.md)
và [định nghĩa chỉ số](../docs/definition.md).
