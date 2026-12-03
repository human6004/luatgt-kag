# Chạy benchmark WebApp — 5 bước

Python >=3.10 và `httpx`; dùng `--env-file` cần thêm `python-dotenv` (đều đã pin
trong requirements dự án). Không cần import KAG,
khởi động Neo4j riêng hay cài thư viện benchmark mới. Trên Windows dùng
`python -X utf8 -B` để in tiếng Việt và không sinh pycache. Nếu `python` trỏ đến
bản thiếu thư viện, có thể dùng `py -3.12` khi bản đó đã cài `httpx` và
`python-dotenv`. Các lệnh dưới chạy từ root repo. Không tự khởi động/chỉnh Docker,
không reset lịch sử hay dữ liệu.

## Hợp đồng API đã đối chiếu source

- Login: `POST /api/auth/login`, JSON `{email,password}` → `accessToken`,
  `expiresAt`, `user`. Hoặc cấp JWT có sẵn bằng biến môi trường.
- Kiểm tài khoản: `GET /api/auth/me`, header `Authorization: Bearer <JWT>`.
- Chat: `POST /api/chat/stream`, cùng header, body
  `{message,contextId:"",conversationId:null|UUID}`. SSE `started` chứa id,
  conversationId và PROCESSING; `done`/`error` chứa trạng thái cuối, answer,
  citations, question, createdAt. Heartbeat `: waiting` không phải đáp án.
- Lịch sử: `GET /api/chat` cùng JWT. Chỉ chứa 50 hội thoại gần nhất, nên dùng tài
  khoản thực nghiệm riêng, không thao tác chat song song bằng tài khoản đó.
- Dừng: WebApp có `POST /api/chat/{id}/stop`; runner không tự hủy câu đang chạy.
- Session HTTP stateless JWT; hội thoại lưu server-side theo owner và UUID gốc.
  JWT hết hạn sau khoảng 1 giờ; khi hết phiên, cung cấp token mới cùng tài khoản.
  Chạy mới tạo hội thoại mới. Resume giữ đúng owner và UUID cũ.

Nguồn: ChatController.java, ChatRequest.java, ChatService.java, ChatRepository.java,
AuthController.java, AuthService.java, SecurityConfig.java trong WebApp/backend;
KagClient.java ràng buộc ngày Việt Nam hiện tại. Không thêm endpoint sản phẩm.

## Dữ liệu 100 lượt hỏi

`benchmark/data/benchmark.csv` và `.json` có 12 cột, 100 lượt hỏi: C1–C7, câu chuẩn,
câu noisy, câu verbose, tiền đề sai và câu ngoài phạm vi corpus. Có 96 câu
độc lập và hai hội thoại, mỗi hội thoại hai lượt:
CHAT01 (Q010–Q011, hỏi tiếp về P.102) và CHAT04 (Q061–Q062, sửa P.130 thành P.131a).
Xem [định nghĩa và rubric](../docs/definition.md). Bộ chuẩn được đóng băng tại
mốc pháp luật 27/11/2026. Lượt gọi trực tiếp dùng ngày Việt Nam hiện tại.
Ghi nhận cả hai mốc khi báo cáo và kiểm tra tính tương đương về hiệu lực khi so sánh.

Phân bố category: C1=20, C2=15, C3=10, C4=15, C5=20, C6=10, C7=10.
Expression: standard=50, noisy=25, verbose=25. Các kiểu diễn đạt được gán cho
các nhiệm vụ khác nhau; không nhân bản một tình huống thành ba bản chỉ đổi cách viết.
Content tags: false_premise=10, underspecified=8, multi_request=17 (nhãn có thể giao nhau).
Hành vi mong đợi: ANSWER=95, CLARIFY=2, ABSTAIN=3. Câu thiếu dữ kiện nhưng rõ
chủ đề có thể yêu cầu trả lời theo điều kiện; không được tự điền dữ kiện còn thiếu.
Reasoning: direct=40, single_step=30, multi_step=30. Phân bố là lựa chọn thiết kế,
không chứng minh độ khó thực tế hoặc số bước model đã thực hiện.
Các câu so sánh một quy tắc trực tiếp dùng single_step; multi_step cần nối các
vai trò/căn cứ để đi tới kết luận. Category và reasoning là hai trục khác nhau.
Đọc điểm theo từng nhóm cùng số đúng/tổng mẫu; 10 câu vẫn là nhóm nhỏ.
Không diễn giải chênh lệch giữa noisy/verbose và standard như tác động thuần của
cách viết vì các nhóm hiện có nội dung khác nhau.

Lưu mã nội dung dataset, cấu hình và checkpoint cùng kết quả. Một lần chấm lại
offline dùng phản hồi lưu sẵn của lần chạy gốc.

## Cấu hình

`benchmark/runner/config.json` chỉ có cấu hình công khai. Base URL mặc định là
WebApp local 8081; thay bằng địa chỉ triển khai thực tế. Timeout 180s, nghỉ 3.1s
giữa câu để dưới giới hạn chat 20 lượt/phút; retries=2 chỉ cho 429 bị từ chối
trước khi lưu chat. Tăng backoff hoặc giảm tốc độ khi dùng tài khoản chung.
Ngân sách được kiểm sau mỗi dòng SSE và trước mỗi retry. Socket không có dữ liệu
trong tối đa 10s được ngắt (WebApp gửi heartbeat mỗi giây); timeout mỗi attempt
được thu nhỏ theo ngân sách còn lại. Với I/O đồng bộ, phát hiện hết ngân sách có
thể trễ tối đa một cửa sổ read đang chờ, không phải deadline thời gian thực cứng.
`dataset_version` là nhãn do người biên soạn khai báo; content ID của snapshot được
ghi tự động. Runner ghi Git revision và cờ local changes. Giá trị `model_version`
trong config là thông tin khai báo. Tên thư mục đầu ra giúp nhận diện LLM của lần chạy.

PowerShell, lựa chọn một cách xác thực (không ghi credentials vào config hoặc CLI):

```powershell
$env:BENCHMARK_TOKEN = Read-Host 'JWT của tài khoản benchmark' -MaskInput
# Hoặc: email và mật khẩu tài khoản đã có, đăng nhập qua endpoint hiện tại.
$env:BENCHMARK_EMAIL = Read-Host 'Email benchmark'
$env:BENCHMARK_PASSWORD = Read-Host 'Mật khẩu benchmark' -MaskInput
```

Hoặc truyền file `.env` hiện có bằng `--env-file .env` ở bước 2.
File nhận `BENCHMARK_TOKEN`, hoặc `BENCHMARK_EMAIL`/`BENCHMARK_PASSWORD`;
nếu thiếu email/mật khẩu benchmark thì dùng `ADMIN_EMAIL`/`ADMIN_PASSWORD` tương ứng.
Biến `BENCHMARK_*` trong môi trường được ưu tiên hơn giá trị cùng tên trong file.
Runner chỉ đọc file khi có `--env-file`; không đưa các biến khác trong file vào
môi trường, không nội suy `${...}` trong giá trị. Resume có thể truyền lại cùng file.

JWT được ưu tiên nếu có cả hai. Không đăng ký tài khoản tự động. Không ghi token,
password vào artifact; auth response không lưu, secret đã biết được redact trong
chat response/metadata. Kết quả chứa câu hỏi và phản hồi đầy đủ nên chỉ dùng dữ
liệu thực nghiệm phù hợp, không đưa nội dung riêng tư ngoài phạm vi vào benchmark.

## Chạy từng bước

### 1. Validate (offline, không ghi output)

```powershell
python -X utf8 -B benchmark/runner/01_validate.py --compare benchmark/data/benchmark.json
```

Kiểm 12 cột, miền nhãn, qid trùng, dữ liệu thiếu, lượt hội thoại liền nhau bắt đầu
từ 1, source IDs, URL và quote nguyên văn. Không chứng minh quan hệ graph có thật,
không tự sửa gold và không tự chốt đáp án đúng về pháp lý. So mã do lệnh in ra
với mã đóng băng trong [README](../docs/README.md).

### 2. Chạy thực nghiệm

Chuyển LLM thủ công trong KAG trước mỗi lần chạy mới. Chạy riêng lệnh ứng với
LLM đang phục vụ. Giữ nguyên corpus, đồ thị, cấu hình KAG ngoài LLM, WebApp,
runner, tài khoản và điều kiện tải trong khả năng kiểm soát. Ghi lại các điều
kiện thực tế để đối chiếu khi viết báo cáo.

```powershell
python -X utf8 -B benchmark/runner/02_run.py --env-file .env --output-dir benchmark/evaluation/gpt-sol-6.2
python -X utf8 -B benchmark/runner/02_run.py --env-file .env --output-dir benchmark/evaluation/claude-sonnet-5.5
python -X utf8 -B benchmark/runner/02_run.py --env-file .env --output-dir benchmark/evaluation/claude-opus-5.5
python -X utf8 -B benchmark/runner/02_run.py --env-file .env --output-dir benchmark/evaluation/deepseek
```

Tên thư mục là nhãn LLM do người thực nghiệm chọn. Dùng cùng thư mục cho bước
2–5 của LLM đó. Runner tự tạo thư mục nếu cần. `model_version` có thể giữ nguyên.
`--dataset` nhận CSV hoặc JSON. Chạy đủ 100 câu cho mỗi LLM.
`--limit` chỉ dùng để kiểm thử tập con ngoài repo và lấy đủ lượt của hội thoại cuối.
Mỗi lần chạy mới có UUID run_id và cặp `ketqua_YYYYMMDD_HHMMSS.csv`,
`checkpoint_YYYYMMDD_HHMMSS.json`. Timestamp UTC+07:00. Trùng tên trong cùng giây
bị từ chối. Checkpoint chứa snapshot dataset/config và mọi event đã nhận.
CSV được cập nhật sau mỗi checkpoint. Không đưa gold vào request chat.

CSV kết quả có cột `answer` ngay trước `response` để đọc câu trả lời trực tiếp.
`answer` lấy từ `response.answer`; để trống nếu API chưa trả nội dung. `response`
vẫn giữ nguyên phản hồi JSON đầy đủ, gồm trích dẫn. Khi resume, runner bổ sung
cột `answer` cho các lượt đã lưu từ checkpoint cũ mà không gọi lại chatbot.

Runner lấy ngày hiện tại của Việt Nam cho mỗi lượt, ghi `metadata.query_date`
vào kết quả/checkpoint. Giữ nguyên bộ chuẩn khi đọc điểm. Kiểm lại hiệu lực
và điều kiện so sánh nếu pháp luật hoặc corpus đã thay đổi so với mốc tham chiếu.

### Tiếp tục sau gián đoạn

```powershell
python -X utf8 -B benchmark/runner/02_run.py --env-file .env --resume benchmark/evaluation/claude-sonnet-5.5/checkpoint_YYYYMMDD_HHMMSS.json
```

Chọn checkpoint từ đúng thư mục LLM. Resume tự lưu cạnh checkpoint, nên bỏ
`--output-dir`. Giữ nguyên LLM trong suốt lần chạy, kể cả khi resume. Giữ
dataset/config/tài khoản như cũ, không truyền limit mới. Các lượt đã ghi kết
quả cuối không gọi lại. Có started ID thì đọc history để khôi phục đúng message;
chưa terminal thì dừng chờ, không gửi lượt tiếp. Nếu bị ngắt sau POST nhưng trước
started ID, API không có idempotency key hoặc lookup theo client request ID:
runner dừng báo outcome chưa xác định, không retry mù. Đối soát trên tài khoản
thực nghiệm; nếu cần chạy mới thì run_id mới và giữ nguyên run cũ. Không tự gắn
một câu cùng text trong history vào qid vì có thể là lượt khác.

HTTP 429 có thể retry với backoff; lỗi 5xx, timeout, mất stream không tự POST lại
vì có thể server đã lưu lượt hỏi. Không thể đảm bảo exactly-once ở khe POST→started
chỉ bằng client; runner chọn dừng bảo toàn kết quả. CSV bị ngắt lúc ghi có thể dựng
lại từ checkpoint khi resume. Checkpoint chưa lưu được phải xử lý lỗi đĩa trước
khi tiếp tục. Không chạy đồng thời hai process trên cùng checkpoint.

### 3. Đánh giá (offline)

```powershell
python -X utf8 -B benchmark/runner/03_evaluate.py --results benchmark/evaluation/claude-sonnet-5.5/ketqua_YYYYMMDD_HHMMSS.csv --reference-date 2026-11-27 --output-dir benchmark/evaluation/claude-sonnet-5.5
```

Mặc định dùng gold trong checkpoint của lần chạy. Với bộ chuẩn này, ghi rõ
`--reference-date 2026-11-27` để tái lập cùng phạm vi hiệu lực khi chấm.
Giữ evidence policy mặc định và dùng cùng rubric, quy trình xác nhận Correctness
cho mọi LLM. Ngày chấm áp dụng ở bước offline. Timestamp các bước có thể khác nhau.
Thay từng `YYYYMMDD_HHMMSS` bằng timestamp trong đúng tên tệp đầu vào.

Bước 03 xuất `evaluate_YYYYMMDD_HHMMSS.csv` và phiếu JSON có hậu tố
`_review_template.json`. Giữ checkpoint cạnh CSV gốc. Chỉ dùng `--reviews`
với phiếu do người chấm xác nhận. Điền tên người chấm, `status` PASS/FAIL/PENDING
và `rationale` theo [rubric](../docs/definition.md). Phiếu được ràng buộc với
bộ phản hồi, gold, ngày tham chiếu từng lượt và phiên bản rubric. Mỗi lần đánh giá tạo tệp có tên mới.

Để nhập phiếu đã xác nhận, sao chép phiếu mẫu thành `correctness_review.json`
trong thư mục LLM, điền `reviewer`, `status` và `rationale`, rồi chấm lại
cùng CSV phản hồi với cùng ngày tham chiếu.

```powershell
python -X utf8 -B benchmark/runner/03_evaluate.py --results benchmark/evaluation/claude-sonnet-5.5/ketqua_YYYYMMDD_HHMMSS.csv --reference-date 2026-11-27 --reviews benchmark/evaluation/claude-sonnet-5.5/correctness_review.json --output-dir benchmark/evaluation/claude-sonnet-5.5
```

Lấy CSV đánh giá vừa sinh để chạy lại bước 4–5. Correctness còn lượt đủ điều
kiện chờ chấm hiển thị `PENDING`. Nhóm không có lượt đủ điều kiện hiển thị `N/A`.

### 4. Tổng hợp (offline)

```powershell
python -X utf8 -B benchmark/runner/04_aggregate.py --evaluation benchmark/evaluation/claude-sonnet-5.5/evaluate_YYYYMMDD_HHMMSS.csv --output-dir benchmark/evaluation/claude-sonnet-5.5
```

Xuất `aggregate_YYYYMMDD_HHMMSS.json`: overall, category, case_group, reasoning,
expected behavior, từng nhãn expression/content và conversation_type; denominator,
N/A coverage/reasons và P50/P95. Điểm theo loại lượt và độ phủ Correctness có trong JSON. Đánh giá Retriever có tập đầu vào riêng.

### 5. Báo cáo (offline)

```powershell
python -X utf8 -B benchmark/runner/05_report.py --aggregate benchmark/evaluation/claude-sonnet-5.5/aggregate_YYYYMMDD_HHMMSS.json --output-dir benchmark/evaluation/claude-sonnet-5.5
```

Xuất `report_YYYYMMDD_HHMMSS.md`, gồm giá trị và lý do N/A, không tự đặt PASS.
Mỗi bước 3–5 có thể chạy lại độc lập từ artifact đầu vào. Công thức, phạm vi mẫu
và chiều đánh giá từng metric nằm trong definition.md.
