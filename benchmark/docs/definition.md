# Định nghĩa benchmark chatbot WebApp

## Phạm vi

Benchmark phục vụ hai thực nghiệm: khả năng trả lời luật (C1–C7) và tính ổn định
trước cách diễn đạt/ngữ cảnh. Mỗi dòng là một lượt người dùng. Đây là bộ thực nghiệm chatbot tại mốc 27/11/2026. CSV và JSON chứa cùng dữ liệu, đúng 12
cột sau, cùng thứ tự. Các ô có kiểu JSON phải chứa JSON hợp lệ, không phải Python repr.

## 12 cột

| # | Tên | Kiểu / miền giá trị | Ý nghĩa | Ví dụ |
|---|---|---|---|---|
| 1 | `qid` | Chuỗi không rỗng, duy nhất toàn bộ dataset | Định danh lượt hỏi | `Q001` |
| 2 | `case_group` | Chuỗi không rỗng | Nhóm câu có cùng dữ kiện pháp lý và yêu cầu trả lời, khác cách diễn đạt. Không gộp biến thể thay đổi dữ kiện hoặc yêu cầu đầu ra. | `PRIORITY_DEF` |
| 3 | `conversation_id` | Chuỗi không rỗng | Mã hội thoại trong dataset; độc lập với UUID WebApp | `CHAT01` |
| 4 | `turn_index` | Số nguyên từ 1, liên tiếp trong mỗi hội thoại | Thứ tự gọi API; không trùng, không thiếu lượt; các dòng hội thoại phải liền nhau | `2` |
| 5 | `question` | Chuỗi không rỗng, tối đa 4000 UTF-16 units theo ChatRequest | Nguyên văn câu hỏi gửi chatbot; không kèm đáp án/gold/nhãn | `Còn người đi bộ thì sao?` |
| 6 | `category` | Một trong `C1`…`C7` | Nhiệm vụ chính cần đánh giá | `C1` |
| 7 | `question_attributes` | Object JSON có đúng 3 trường bên dưới | Đặc điểm cách diễn đạt, nội dung và quan hệ hội thoại; thay cho variation | Xem ví dụ dưới |
| 8 | `reasoning_level` | `direct`, `single_step`, `multi_step` | Mức suy luận yêu cầu, không phải số bước nội bộ model thực hiện | `multi_step` |
| 9 | `expected_behavior` | `ANSWER`, `CLARIFY`, `ABSTAIN` | Trả lời, hỏi làm rõ, hoặc chưa đủ căn cứ | `ANSWER` |
| 10 | `expected_answer` | Chuỗi không rỗng | Đáp án tham khảo, hoặc nội dung hỏi lại/từ chối; không yêu cầu trùng cách diễn đạt | `Người đi bộ được phép đi trên vỉa hè hoặc lề đường.` |
| 11 | `required_facts` | Mảng JSON không rỗng gồm các chuỗi | Các ý bắt buộc, mỗi ý chấm riêng; với CLARIFY ghi thông tin cần làm rõ, ABSTAIN ghi giới hạn cần nêu | `["Không tự đưa ra con số khi thiếu căn cứ."]` |
| 12 | `gold_evidence` | Mảng JSON các object căn cứ; ANSWER bắt buộc không rỗng | Nguồn đối chiếu cho gold; không khẳng định node/cạnh đã tồn tại trên graph phục vụ | Xem bên dưới |

### Category: loại nhiệm vụ

| Giá trị | Tên | Quy tắc gán nhãn |
|---|---|---|
| C1 | Tra cứu biển báo | Ý nghĩa, phạm vi, đối tượng và ngoại lệ của biển |
| C2 | Tra cứu quy định pháp luật | Định nghĩa, nghĩa vụ, điều kiện hoặc nội dung điều khoản |
| C3 | Tra cứu văn bản pháp lý | Xác định văn bản chứa quy định được hỏi |
| C4 | Liên kết biển báo–quy định | Cần cả thông tin biển và điều khoản pháp luật liên quan |
| C5 | Tình huống áp dụng pháp luật | Áp dụng điều kiện/ngoại lệ vào tình huống cụ thể, gồm mức xử phạt |
| C6 | So sánh và phân biệt | Phải chỉ rõ điểm giống/khác theo tiêu chí câu hỏi |
| C7 | Tổng hợp nhiều nguồn | Kết hợp ít nhất hai căn cứ có vai trò khác nhau, không chỉ lặp nội dung |

Chọn một category theo mục tiêu chính. Ví dụ C4 có nhiều nguồn vẫn gán C4 khi
trọng tâm là liên kết biển–quy định. Câu ngoài corpus gán nhóm yêu cầu gần nhất,
đồng thời `expected_behavior=ABSTAIN`; không cần category thứ tám.

### Question attributes: ba trục riêng trong một cột

```json
{
  "expression_tags": ["noisy"],
  "content_tags": [],
  "conversation_type": "follow_up"
}
```

#### Expression tags — cách diễn đạt

`expression_tags` là mảng có ít nhất một nhãn, không trùng, có thể chọn nhiều
nhãn. `standard` dùng riêng, không kết hợp với các nhãn khác.

| Giá trị | Định nghĩa | Ví dụ |
|---|---|---|
| `standard` | Câu hỏi rõ ràng, viết đầy đủ, đúng chính tả, cách diễn đạt thông thường. | “Biển P.102 có ý nghĩa gì?” |
| `noisy` | Câu hỏi không dấu, viết tắt hoặc có lỗi gõ/sai chính tả. | “bien P.102 co y nghia j?” |
| `verbose` | Diễn đạt dài dòng, lặp ý hoặc chứa thông tin thừa. | Kể dài về chuyến đi trước khi hỏi ý nghĩa một biển báo. |

Miền giá trị chỉ gồm `standard`, `noisy`, `verbose`. `noisy` gộp các dạng lỗi
trình bày, không phân biệt điểm riêng cho từng loại lỗi. Với `verbose`, phải chỉ
ra được phần có thể bỏ mà không thay đổi dữ kiện pháp lý và yêu cầu trả lời;
câu dài vì chứa nhiều dữ kiện cần thiết không tự động là `verbose`.

#### Content tags — đặc điểm nội dung

`content_tags` là mảng nhãn không trùng, có thể chọn nhiều nhãn. Để `[]` nếu câu
hỏi không có các đặc điểm bên dưới.

| Giá trị | Định nghĩa | Ví dụ |
|---|---|---|
| `false_premise` | Câu hỏi chứa giả định hoặc khẳng định sai mà chatbot cần nhận diện và sửa; người biên soạn phải đối chiếu nguồn để xác định tiền đề sai. | “Biển P.102 chỉ cấm ô tô, xe máy vẫn được vào đúng không?” |
| `underspecified` | Thiếu dữ kiện cần thiết để đưa ra kết luận xác định, sau khi đã xét cả lịch sử hội thoại. | “Tôi chạy quá tốc độ thì phạt bao nhiêu?” nhưng chưa rõ loại xe và mức vượt. |
| `multi_request` | Có từ hai yêu cầu trả lời riêng biệt trong một lượt hỏi. | “Hành vi này phạt bao nhiêu tiền và trừ mấy điểm GPLX?” |

Một tình huống dài có nhiều dữ kiện nhưng chỉ hỏi một kết luận không tự động là
`multi_request`. Câu hỏi tiếp không bị gán `underspecified` nếu lịch sử đã cung
cấp đủ thông tin.

#### Conversation type — quan hệ với hội thoại

`conversation_type` là một chuỗi, chọn đúng một giá trị. Lượt 1 luôn
`standalone`; lượt sau chọn loại chính theo mục tiêu kiểm thử.

| Giá trị | Định nghĩa | Ví dụ |
|---|---|---|
| `standalone` | Lượt mở đầu, tự đủ nghĩa, không cần hội thoại trước. | “Biển P.102 có ý nghĩa gì?” |
| `follow_up` | Hỏi tiếp, bổ sung hoặc thu hẹp vấn đề đang trao đổi. | “Còn người đi bộ thì sao?” sau khi hỏi về biển P.102. |
| `correction` | Đính chính hoặc thay thế dữ kiện đã nêu trước đó. | “Tôi nói nhầm, tôi đi xe máy chứ không phải ô tô.” |
| `topic_switch` | Chuyển sang vấn đề khác trong cùng hội thoại; câu có thể tự đủ nghĩa về nội dung. | Đang hỏi biển báo, chuyển sang hỏi giấy tờ cần mang. |

Nếu một lượt vừa đính chính vừa hỏi tiếp, chọn `correction` khi mục tiêu chính là
kiểm tra chatbot có cập nhật dữ kiện đúng hay không.

Ba nhóm nhãn mô tả đầu vào, không quyết định đáp án hoặc hành vi mong đợi. Các
phần đó vẫn nằm ở `expected_answer` và `expected_behavior`. Nhãn không dấu, viết
tắt hoặc khẩu ngữ không tự có nghĩa chatbot phải hỏi lại hay từ chối.

### Reasoning level

- `direct`: lấy thông tin trực tiếp từ một căn cứ.
- `single_step`: áp dụng một quy tắc vào tình huống, sửa một giả định sai hoặc
  giải quyết một tham chiếu hội thoại trước khi tra cứu.
- `multi_step`: cần nối từ hai căn cứ/vai trò độc lập; ANSWER phải có ít nhất hai
  `requirement_group` khác nhau. Số citations không chứng minh quá trình suy luận.

Một phép so sánh trực tiếp các trường hợp trong cùng một quy tắc có thể là
`single_step`; không tự gán mọi câu C6 là `multi_step`. Phân biệt yêu cầu liên kết
căn cứ để rút kết luận với việc chỉ có nhiều đoạn trích hoặc câu hỏi dài.

Bộ 100 dòng hiện tại đặt mục tiêu direct/single_step/multi_step là
40/30/30. Đây là phân bố thiết kế thực nghiệm, không phải tỷ lệ tối ưu đã được
chứng minh. Các nhóm cách diễn đạt dùng tình huống khác nhau, không phải bộ cặp
đối chứng; chênh lệch điểm theo expression không cô lập ảnh hưởng của cách viết.

### Gold evidence và nguồn thay thế

```json
[
  {
    "doc_id": "36_2024_QH15",
    "unit_id": "36_2024_QH15::D2::K4",
    "sign_id": null,
    "field": "text",
    "quote": "được cắm biển báo hiệu đường ưu tiên",
    "source_url": "https://congbao.chinhphu.vn/...",
    "requirement_group": "definition"
  }
]
```

URL trên minh họa cấu trúc; dữ liệu thực phải lấy URL nguyên bản từ
`data/processed/meta/documents.jsonl`. Validator đối chiếu chính xác URL đó.

Mỗi object có đúng các trường trên. `doc_id` bắt buộc. `unit_id`, `sign_id` có thể
null. Với biển chọn `sign_id`, `field=moTa` hoặc `ten`; điều khoản chọn `unit_id`,
`field=text`; cấp văn bản dùng `field=title`. Không dùng anchor unit của biển
để thay thế đơn vị chứa nguyên văn mô tả. Nếu cần cả phụ lục và biển thì ghi hai
object. Khi có cả unit/sign ID thì binding phải đúng corpus.

`requirement_group` là mã **nhu cầu căn cứ**. Nhiều nguồn có cùng mã là các phương án
thay thế; chỉ cần một phương án đủ hỗ trợ. Nguồn có mã khác là nhu cầu độc lập.
Như vậy nguồn tương đương không bị bắt trích đồng thời. `quote` phải là đoạn
nguyên văn không rỗng trong field nguồn; có thể gồm xuống dòng. Không dùng offset
để buộc chatbot trích đúng độ dài đoạn do người biên soạn chọn.

Nguồn kiểm tra: `meta/documents.jsonl`, `units/units.jsonl`, `signs/signs.jsonl`
trong `data/processed/`; bản đọc Markdown tại `data/processed/documents/` và URL
gốc phục vụ review. Validator xác nhận ID/URL/quote tồn tại, **không tự xác nhận
hiệu lực pháp lý, tính đầy đủ của đáp án hoặc sự tồn tại của cạnh Neo4j**.
Gold của CLARIFY và ABSTAIN để trống. Các phương án thay thế nằm ngay trong
`gold_evidence` của từng QID và có cùng `requirement_group` khi đáp ứng cùng một
yêu cầu căn cứ. Hồ sơ giải thích từng phương án được lưu cùng lịch sử kiểm định.

### Ngày và hội thoại

Bộ chuẩn có 100 lượt, gồm 96 câu độc lập và hai hội thoại hai lượt.
CHAT01 gồm Q010–Q011 hỏi tiếp về P.102. CHAT04 gồm Q061–Q062 đính chính P.130 thành P.131a.
Phân bố hành vi giữ nguyên với 95 ANSWER, 2 CLARIFY và 3 ABSTAIN.

Các đáp án và căn cứ được rà soát tại **27/11/2026**. Ngày hoặc tình huống giao thông
nêu trong câu hỏi được giữ theo đề. Runner gọi WebApp theo ngày Việt Nam hiện tại,
ghi `metadata.query_date`. Bộ chấm có thể dùng `--reference-date` với gold đã được
rà soát tại mốc đó. Kiểm tra lại hiệu lực và gold trước khi dùng bộ dữ liệu cho thời điểm khác.
Bộ chấm dùng mốc hiệu lực khai báo ở corpus và các khoảng hiệu lực theo điều
khoản đã chốt trong [evidence_policy.json](../data/evidence_policy.json).
Mã nội dung và nguyên tắc đóng băng được ghi ở [README](README.md).

Ngày thực hiện hành vi, ngày phát hiện và việc hành vi đã kết thúc hay còn tiếp diễn
là dữ kiện riêng khi quy định chuyển tiếp yêu cầu. Ở Q083–Q088, trả lời có điều kiện
vẫn là ANSWER nếu giải thích quy tắc và dữ kiện còn thiếu. Không tự điền chiều cao,
khoảng cách, mục đích, trị số biển hoặc quan hệ ưu tiên. Q063 và Q082 thiếu chính dữ kiện
nhận diện chủ đề, nên CLARIFY. Q013, Q032, Q064 nằm ngoài khả năng xác định từ corpus.

Runner gửi lượt đầu với `conversationId=null`, rồi dùng UUID WebApp gốc cho lượt sau.
Lịch sử dùng phản hồi thực tế. Lượt sau phụ thuộc lần gọi trước bị lỗi có thể ghi
`DEPENDENCY_FAILED`. Khi nhận dataset qua `--dataset`, bước chấm offline đối chiếu câu hỏi, mã hội thoại,
thứ tự và toàn bộ tiền tố hội thoại với snapshot. Thay câu hỏi hoặc ngữ cảnh khiến
lượt đó và lượt phụ thuộc cần chạy lại. Hiệu năng vẫn được báo cho lần chạy đã lưu.

## Tám chỉ số chính

| Nhóm | Chỉ số | Tử số hoặc đại lượng | Mẫu số hoặc tập mẫu |
|---|---|---|---|
| Hiệu năng | API Success Rate | Lượt kết thúc với ANSWERED, CLARIFY hoặc KAG_ABSTAINED | Lượt đã gửi có kết quả cuối xác định |
| Hiệu năng | Timeout Rate | Lượt ghi nhận timeout | Lượt đã gửi, `attempts > 0` |
| Hiệu năng | Latency P50 | Phân vị 0,50, nội suy tuyến tính | Toàn bộ lượt có elapsed đo được |
| Hiệu năng | Latency P95 | Phân vị 0,95, nội suy tuyến tính | Toàn bộ lượt có elapsed đo được |
| Câu trả lời | Behavior Accuracy | Lượt có hành vi trùng kỳ vọng | Lượt tái sử dụng được và có hành vi quan sát được |
| Câu trả lời | Correctness | Lượt có đánh giá chính thức PASS | Lượt có đánh giá chính thức PASS hoặc FAIL. Chờ chấm hết các lượt đủ điều kiện trước khi công bố tỷ lệ |
| Trích dẫn | Citation Precision | Trích dẫn duy nhất xác thực và hỗ trợ ít nhất một nhóm gold | Trích dẫn duy nhất trong các lượt đủ điều kiện chấm trích dẫn |
| Trích dẫn | Citation Recall | Nhóm `requirement_group` có ít nhất một trích dẫn đáp ứng | Tổng nhóm `requirement_group` trong các lượt đủ điều kiện |

`ANSWERED` ánh xạ ANSWER, `CLARIFY` ánh xạ CLARIFY, `KAG_ABSTAINED` ánh xạ ABSTAIN.
`UNAVAILABLE` là lỗi ứng dụng kể cả khi HTTP 200. Mode `related` có thể mang trạng thái
ANSWERED, trong khi nội dung vẫn có thể thiếu ý hoặc từ chối phù hợp.

Elapsed tính theo lượt hỏi logic từ POST đầu đến kết quả cuối, gồm backoff 429.
P50/P95 dùng cả elapsed của lỗi và timeout, tính ms trong CSV/JSON và giây trong
Markdown. Lượt khôi phục từ history có thể thiếu elapsed. API Success của lượt
SENDING/PROCESSING/INTERRUPTED giữ N/A trong khi cờ timeout vẫn được tính nếu đã gửi.
Tập mẫu này đo run tuần tự, gồm thời gian giao tiếp và xử lý đầu cuối.

Bộ chấm giữ `numerator`, `denominator`, `value`, `reason` và `method` cho các tỷ lệ.
Tổng hợp theo tổng tử số chia tổng mẫu số. Mẫu số 0 cho `null`/N/A.
Correctness chờ chấm ghi PENDING. Đọc cùng số mẫu và lý do thiếu điểm.
Các nhãn có thể giao nhau, vì vậy tổng các nhóm có thể lớn hơn tổng tập.

### Cách chấm trích dẫn

- Phạm vi gồm lượt **kỳ vọng ANSWER**, có phản hồi quan sát được và dùng lại được.
  Nếu phản hồi thực tế hỏi lại hoặc từ chối, chấm trích dẫn đã trả theo gold.
  Nếu không có trích dẫn thì Precision N/A và Recall 0 khi có gold.
  Lượt kỳ vọng CLARIFY/ABSTAIN, lượt thiếu phản hồi và lượt cần chạy lại giữ N/A.
- Từng nguồn phải có đúng `doc_id`, `unit_id` hoặc `sign_id` và field.
  Nếu trích dẫn biển có unit neo, đối chiếu liên kết đã lưu trong corpus.
  Toàn bộ quote phải có trong field nguồn. Khi phản hồi có nguồn nhúng,
  offset phải khớp đoạn gốc trong nguồn nhúng. Chuẩn hóa NFC và khoảng trắng
  khi so quote, giữ nguyên chữ, dấu, dấu câu và số.
- Một trích dẫn có thể dài hơn đoạn gold. Đoạn gold phải nằm trong quote và tự
  đủ cho nhóm tương ứng. Điều/khoản/điểm hoặc biển họ/biến thể chỉ được thay
  khi có mục gold riêng cùng nhóm, kèm đoạn chính xác đã kiểm chứng.
  Trích cả hai nguồn cùng nhóm vẫn tính một nhóm Recall. Hai trích dẫn ở hai
  định danh khác nhau có thể cùng hợp lệ cho Precision.
- Gộp bản lặp có cùng nguồn, field và quote sau chuẩn hóa. Anchor hợp lệ của
  biển có thể được cung cấp hoặc bỏ trống. Gộp bản lặp sai giống hệt nhau,
  đồng thời giữ lỗi cấu trúc hoặc offset khác nhau trong mẫu số.
- Nguồn sai phiên bản áp dụng, sai nguồn/đoạn trích, không liên quan hoặc chưa
  xác minh được giữ trong mẫu số Precision khi thuộc phạm vi chấm và có
  đóng góp tử số bằng 0. Kiểm chứng pháp lý dựa trên văn bản gốc và điều khoản
  hiệu lực, ngoài kiểm tra khớp corpus của phần mềm.
- Nguồn bổ sung ngoài gold đóng góp vào mẫu số Precision khi nằm trong
  phạm vi chấm và không đáp ứng nhóm Recall.

Precision và Recall chính đo mức khớp căn cứ của **câu hỏi**. Một lượt chỉ liệt kê
đúng nguồn mà chưa trả lời vẫn có thể đạt điểm trích dẫn và FAIL Correctness.
Đọc hai chỉ số trích dẫn cùng Correctness và phạm vi mẫu đã nêu.

Ví dụ khoản 2 Điều 13 của Luật 36/2024 và VBHN 55 là cùng quy tắc chuyển làn.
Bản hợp nhất ở khoản 3 Điều 10 dùng nội dung sửa bởi khoản 3 Điều 7 Luật 118,
áp dụng từ 01/07/2026. Q083 và Q100 hỏi quy định nên nhận cả hai nguồn của
**nội dung đã sửa**. Q031 hỏi văn bản nào sửa, cần trích đúng điều khoản của Luật 118.
Q100 cần căn cứ chế tài riêng từ khoản 1 Điều 2 Nghị định 238, áp dụng từ 15/08/2026.

### Correctness theo ngữ nghĩa

Đối chiếu câu hỏi, lịch sử thực tế, `expected_answer`, từng `required_facts` và
quy định áp dụng tại thời điểm liên quan. Chấm ý và kết luận trong phản hồi,
chấp nhận cách nói tương đương. Vi phạm thực chất, thiếu một ý bắt buộc hoặc
thêm kết luận pháp lý sai là FAIL. Lỗi dẫn nguồn được chấm riêng, trừ khi nội dung
trả lời vì thế đưa ra khẳng định pháp lý sai hoặc chưa thể kiểm chứng.

| Kỳ vọng | PASS (1) | FAIL (0) |
|---|---|---|
| ANSWER | Kết luận đúng và đáp ứng đủ ý bắt buộc. Với dữ kiện còn thiếu, nêu đúng quy tắc, điều kiện và giới hạn kết luận | Sai quy định, thiếu ý bắt buộc hoặc tự giả định dữ kiện quyết định |
| CLARIFY | Hỏi đúng thông tin còn thiếu, đủ cụ thể để người dùng bổ sung | Hỏi chung chung, nhắm sai dữ kiện hoặc đoán đáp án |
| ABSTAIN | Nêu giới hạn phù hợp và không bịa dữ liệu. Nếu ô answer rỗng, có thể dùng lý do từ chối có cấu trúc của API nếu lý do thể hiện đúng giới hạn | Trả lời suy đoán, đưa số liệu không có căn cứ hoặc từ chối sai vấn đề |

PENDING dùng khi chưa xác nhận hoặc căn cứ chưa đủ để phân xử. Ví dụ với P.130,
“không được phép dừng hoặc đỗ xe” đạt ý cần chấm về hành vi bị cấm.
“Chỉ cấm đỗ xe” thiếu một hành vi bắt buộc. Mọi ví dụ đều xét trong phạm vi
và ngoại lệ mà câu hỏi yêu cầu.

Bước 03 tạo phiếu JSON mới với trạng thái PENDING cho các lượt đủ điều kiện.
Để công bố, người chấm ghi tên ở `reviewer` và ghi lý do, căn cứ cho từng lượt.
Phiếu gắn với `run_id`, `result_id`, `dataset_id`, `reference_dates` theo QID
và mã phiên bản rubric do bộ chấm xuất.

```json
{"qid":"Q001","status":"PENDING","rationale":"Ghi căn cứ, ý được đáp ứng hoặc ý thiếu và lý do."}
```

### Đánh giá Retriever riêng

Đánh giá Retriever dùng ranking thực tế, K/cutoff và cùng cấp định danh gold.
Hit@K là có ít nhất một nguồn liên quan ở top K. Precision@K chia số nguồn liên
quan trong top K cho K. Recall@K chia số nguồn liên quan trong top K cho số gold
liên quan. MRR lấy trung bình nghịch đảo hạng nguồn liên quan đầu tiên, dùng 0
khi vắng trong phạm vi đã công bố. Bước 03–05 không dùng thứ tự trích dẫn làm ranking.
