# Phân tích và sửa lỗi lấy thông tin biển báo

Ngày thực hiện: 27/11/2026.

## 1. Kết luận và phạm vi xác minh

Đã tái hiện trường hợp retriever lấy được node biển báo có đầy đủ mô tả, nhưng solver loại nguồn trước khi đưa cho model. Embed và dựng graph không thay thế bước kiểm tra nguồn này.

Theo chủ dự án, dữ liệu biển báo đã được nạp và embed đầy đủ. Kiểm tra offline dùng node thật trong gói graph đã lưu và giả lập kết quả vector search; chưa kiểm tra Neo4j live hoặc chất lượng câu trả lời của model sau sửa.

## 2. Dữ liệu đối chiếu

- Nguồn yêu cầu: [QC2024.json](../data/processed/signs/signs_app_va_enums/QC2024.json).
- Dữ liệu dùng để dựng graph: [signs.jsonl](../data/processed/signs/signs.jsonl).
- Kết quả benchmark: [ketqua_20261124_152741.csv](output/ketqua_20261124_152741.csv).
- Snapshot đáp án tại thời điểm chạy: [checkpoint_20261124_152741.json](output/checkpoint_20261124_152741.json).

Đối chiếu theo `sign_id`: cả 453 bản ghi có nội dung `legal_description` khớp `mo_ta`, đồng thời khớp `record_type`, `description_scope` và tên biển. Không cần tạo một đường đọc JSON riêng khi trả lời: tiếp tục dùng nội dung graph và provenance hiện có.

| Trường trong QC2024.json | Trường dữ liệu graph / solver | Ý nghĩa |
|---|---|---|
| `sign_code` | `ma_bien` / `maBien` | Mã biển được hỏi |
| `legal_description` | `mo_ta` / `moTa` | Mô tả pháp lý, gồm điều kiện và ngoại lệ |
| `record_type` | `record_type` / `recordType` | `standalone`, `family`, `variant` |
| `description_scope` | `description_scope` / `descriptionScope` | `specific`, `contextual`, `family_shared`, `unverified` |
| `parent_code` | `parent_sign_id` / `parentSignId` | Liên kết biển con với biển cha cùng phiên bản QCVN |

`family` là phân loại quan hệ dữ liệu; không tự động có nghĩa là bản ghi không có nội dung riêng. Ví dụ P.127 có `record_type=family` nhưng `description_scope=specific`.

## 3. Vị trí và cơ chế lỗi trước sửa

### 3.1. Hàm lọc nguồn chính

File: [kag/legal_solver.py](../kag/legal_solver.py), hàm `_sign_applicable()`.

1. Điều kiện `codes != {ma_bien}` so sánh toàn bộ tập mã trong câu hỏi với một mã của từng node. Hỏi P.130 và P.131a thì cả hai nguồn đều bị loại.
2. Nhánh `kind == 'family'` chỉ chấp nhận câu hỏi có từ “nhóm/họ” hoặc “nội dung chung”, nên loại P.127 dù bản ghi có mô tả `specific`.
3. Điều kiện cuối chỉ chấp nhận `specific` hoặc câu hỏi về nội dung chung. P.124a/P.131a có mô tả `contextual`, nên bị loại khi người dùng hỏi đúng mã. Biển cha được lấy thêm cũng bị chặn vì mã khác biển con.

Hàm này được gọi cả khi chọn nguồn trong `_direct_source_rows()` và khi xác minh nguồn trả ra trong `verify_native_sources()` ở [artifacts.py](../kag/http_api/artifacts.py). Sửa ở hàm dùng chung để hai bước áp dụng cùng quy tắc.

### 3.2. Lấy nguồn chính xác theo mã

File: [kag/retriever/retriever.py](../kag/retriever/retriever.py), hàm `Retriever._exact_keys()`.

Nhánh biển báo chỉ chạy khi câu hỏi có đúng một mã. Câu hỏi so sánh hai biển phải phụ thuộc hoàn toàn vào thứ hạng vector, dù mã node đã được nêu rõ.

Trong `aanswer()` của solver, danh sách nguồn chính xác còn bị cắt `[:1]` trước khi ưu tiên đóng gói evidence. Cần giữ các nguồn biển được chỉ rõ trong câu hỏi so sánh; cách ưu tiên điều khoản hiện có vẫn được giữ.

Với câu hỏi kết hợp biển và điều luật, cần thu thập cả hai loại nguồn. Không được kết thúc nhánh exact lookup ngay sau khi tìm thấy biển và bỏ qua khoản/điều đã được người dùng chỉ rõ.

### 3.3. Bộ lọc điều luật áp nhầm lên biển báo

Trong `_direct_source_rows()` của [legal_solver.py](../kag/legal_solver.py), bộ lọc số hiệu văn bản và tọa độ điều/khoản/điểm trước đây áp lên mọi node. Ví dụ câu hỏi có W.208 và khoản 1 Điều 22 Luật 36/2024/QH15: nguồn biển thuộc Thông tư 51/2024, không phải Luật 36/2024; metadata của biển cũng không có `dieu_number=22`, `khoan_number=1`. Vì vậy nguồn biển bị loại dù mã và phiên bản đã khớp.

Đã tái hiện việc nguồn biển bị loại trên Q006, Q033, Q034, Q037, Q079, Q080. Đây còn là lý do các câu đã có trạng thái `ANSWERED` vẫn có thể thiếu căn cứ biển báo.

### 3.4. Tác động quan sát được

| Câu | Nguồn cần dùng | Trước sửa trong kiểm tra offline |
|---|---|---|
| Q015 | P.104 | Mô tả `moTa` 153 ký tự đi được đến đầu vào model |
| Q008 | P.130 và P.131a | Node được lấy về nhưng cả hai bị lọc |
| Q016 | P.124a | Biển con và cha được lấy về nhưng không có nguồn hợp lệ |
| Q018 | P.127 | Bị chặn vì phân loại `family` |
| Q046 | P.123a và P.124a | Node được lấy về nhưng cả hai bị lọc |
| Q077 | P.131a và quy định mở cửa xe | Nguồn biển bị chặn vì `contextual` |
| Q086 | P.127; thiếu số tốc độ trên biển | Nguồn biển bị chặn; vẫn cần hỏi rõ số trên biển khi trả lời |

Khi không còn nguồn nào, solver trả `no_source` và WebApp ghi `KAG_ABSTAINED`. Nếu còn nguồn điều khoản khác, kết quả có thể là trả lời một phần hoặc `related`; không phải mọi lỗi lọc đều tạo abstain.

Benchmark có 24 lượt `KAG_ABSTAINED`: 3 đúng kỳ vọng, 20 lượt kỳ vọng `ANSWER`, 1 lượt kỳ vọng `CLARIFY`. Trong 20 lượt kỳ vọng trả lời, 18 lượt cần căn cứ biển báo. Chưa kết luận sửa bộ lọc sẽ tự động giải quyết toàn bộ 21 lượt lệch kỳ vọng.

## 4. Cách sửa đã triển khai

- Đối chiếu từng mã nguồn với tập mã trong câu hỏi thay cho yêu cầu hai tập bằng nhau.
- Dùng `description_scope` để quyết định khả năng sử dụng nội dung; cho phép `specific` dù bản ghi thuộc loại `family`.
- Cho phép `contextual`/`family_shared` khi mã được hỏi chính xác; giữ nguyên toàn bộ mô tả để model phân biệt điều kiện và ngoại lệ giữa các biến thể.
- Giữ thêm mô tả chung của biển cha nếu bản ghi con được hỏi có `parent_sign_id` trỏ đúng đến cha, cùng phiên bản QCVN, và bản ghi cha có `description_scope=family_shared`. Không suy đoán quan hệ cha–con từ tiền tố mã.
- Giữ việc loại mã/nguồn chưa xác minh về nội dung (`unverified`, `unverified_code`), sai phiên bản QCVN; chặn trạng thái xung đột hoặc chỉ dùng tham khảo.
- Lấy nguồn chính xác cho nhiều mã cùng điều khoản được nêu rõ; giữ ưu tiên các nguồn biển và nguồn điều khoản chính khi đóng gói evidence, trong giới hạn `top_k` hiện có.
- Không áp số hiệu/tọa độ điều luật lên nguồn biển đã qua kiểm tra mã/QCVN khi câu hỏi có nêu mã biển. Bộ lọc điều luật tiếp tục áp dụng cho các nguồn điều khoản.
- Nhắc model phân biệt từng mã trong mô tả, không suy rộng điều kiện của biển này sang biển khác.

Không thay schema, dữ liệu biển, graph, embeddings hoặc Compose. Giữ xác minh nguyên văn, provenance, hiệu lực và danh tính nguồn; bước xác minh trích dẫn được truyền thêm ngữ cảnh cha–con để dùng đúng cùng quy tắc với solver. Không nạp `QC2024.json` thành dependency mới của đường trả lời.

## 5. File và dòng đã sửa

Số dòng dưới đây theo phiên bản file sau sửa ngày 27/11/2026. Các thay đổi khác có sẵn trong checkout được giữ nguyên.

| File | Dòng sau sửa | Nội dung và lý do |
|---|---|---|
| [kag/legal_solver.py](../kag/legal_solver.py#L347) | 347–374 | Sửa `_sign_applicable()`: nhận thêm ngữ cảnh `related_signs`; kiểm mã theo thành viên trong tập mã, kể cả metadata legacy; chấp nhận mô tả `specific`, `contextual`, `family_shared` đúng phạm vi; xét biển cha qua liên kết dữ liệu thật; giữ chặn nguồn không đủ điều kiện. |
| [kag/legal_solver.py](../kag/legal_solver.py#L681) | 681–725 | Sửa `_direct_source_rows()`: truyền metadata biển liên quan vào bộ lọc; không áp bộ lọc văn bản/điều/khoản của luật lên nguồn biển hợp lệ được nêu trong cùng câu hỏi. |
| [kag/legal_solver.py](../kag/legal_solver.py#L808) | 808–809 | Bổ sung hướng dẫn model phân biệt từng mã trong trích đoạn, giữ điều kiện và ngoại lệ, không áp nhầm quy tắc của biến thể khác. |
| [kag/legal_solver.py](../kag/legal_solver.py#L889) | 889–891 | Giữ ưu tiên các nguồn `TrafficSign` chính xác và nguồn điều khoản chính khi đóng gói evidence; không chỉ lấy một nguồn đầu tiên. |
| [kag/retriever/retriever.py](../kag/retriever/retriever.py#L122) | 122–171 | Sửa `_exact_keys()`: hỗ trợ nhiều mã; thu thập nguồn biển cùng nguồn điều luật được chỉ rõ, loại trùng và giữ giới hạn `top_k`; vẫn lấy cha theo `parent_sign_id` cùng QCVN. |
| [kag/http_api/artifacts.py](../kag/http_api/artifacts.py#L904) | 904, 923 | Truyền metadata biển trong catalog đã xác minh cho `_sign_applicable()` khi kiểm trích dẫn, để nguồn chung của biển cha không bị từ chối sau khi solver đã chọn hợp lệ. Không bỏ bước đọc lại/xác minh nguồn. |

### 5.1. Chi tiết điều kiện mới

1. Câu có nhiều mã: nguồn được chấp nhận nếu mã của nó thuộc các mã đang hỏi. Ví dụ hỏi P.130 và P.131a thì có thể dùng cả hai; P.104 vẫn bị loại nếu không liên quan đến mã nào được hỏi.
2. `specific`: dùng mô tả riêng của bản ghi, kể cả khi `record_type=family`. P.127 không còn bị từ chối chỉ vì được dùng làm cha của các biến thể.
3. `contextual` hoặc `family_shared`: dùng được khi có mã cụ thể hoặc ý định hỏi nội dung chung phù hợp. Trích đoạn được giữ nguyên để model đọc đúng phần áp dụng cho mã đang hỏi.
4. Biển cha: chỉ bổ sung tự động nội dung `family_shared`, khi một bản ghi con hợp lệ trong ngữ cảnh trỏ đến đúng `QCVN::mã_cha`. Ví dụ P.131a dùng thêm mô tả chung của P.131, bao gồm ngoại lệ chung mà bản ghi con không lặp lại đầy đủ.
5. Không thay biển con bằng quy tắc riêng của cha: hỏi P.127a không tự động dùng mô tả `specific` của P.127 làm quy tắc chung. Biển cha P.123 có scope `unverified` vẫn bị loại khi hỏi P.123a.
6. Tiếp tục chặn scope `unverified`, loại `unverified_code`, kiểu/scope không được schema chấp nhận, sai phiên bản QCVN, nguồn hết hiệu lực; bổ sung chặn rõ `source_conflict` và `reference_only`.
7. Nguồn vẫn phải vượt qua kiểm tra nguyên văn, span trích dẫn, mã định danh, metadata và đọc lại từ graph trong `verify_native_sources()`.
8. Metadata legacy không có bộ nhãn `record_type`/`description_scope`/`verification_status` vẫn được hỗ trợ, nhưng nếu câu hỏi nêu mã biển thì `ma_bien` phải khớp. Nguồn P.104 không được lọt vào câu hỏi W.208 chỉ vì thiếu bộ nhãn mới.

### 5.2. Thay đổi local có sẵn về verification_status

Trước task này, checkout đã bỏ điều kiện chỉ cho phép `verification_status=verified_pdf` trong `_sign_applicable()`. Thay đổi đó được giữ lại; báo cáo không quy việc gỡ điều kiện này cho lần sửa hiện tại.

Trong `QC2024.json`, trạng thái là `matched_md` (340), `derived_from_md` (50), `review_required` (63). Dữ liệu graph chuẩn hóa đang ghi `review_required`; các trạng thái này không tương đương việc tự xác nhận `verified_pdf`. Không sửa hoặc nâng nhãn xác minh của dữ liệu. Việc chọn nguồn dựa thêm trên scope, phiên bản, mã, liên kết cha–con và kiểm nguyên văn; đây không phải lời khẳng định mọi nội dung corpus đã được kiểm chứng pháp lý độc lập.

## 6. Kiểm tra đã thực hiện

Kiểm thử tạm được lưu ngoài repository tại `D:\study\caoDATA-workspace\sign-filter-20261127\test_sign_filter.py`, theo quy tắc workspace của dự án. Không thêm test mới vào repo.

| Kiểm tra | Kết quả | Phạm vi |
|---|---|---|
| Hồi quy trước sửa | Đã tái hiện lỗi | So sánh nhiều mã, P.127, biến thể contextual/shared, và nguồn biển trong 6 câu kết hợp điều luật thất bại trước khi sửa phần tương ứng. |
| Kiểm thử tạm sau sửa | 21/21 test đạt | Kiểm tra mã/QCVN, scope, quan hệ cha–con, nguồn xung đột/tham khảo, hiệu lực, trích đoạn, metadata legacy và câu hỏi kết hợp điều luật. |
| Đối chiếu QC2024 với dữ liệu graph | 453/453 khớp | Mô tả, loại bản ghi, phạm vi mô tả và tên biển. |
| Thử chọn nguồn cho từng mã QC | Đạt | 426 bản ghi có scope khác `unverified` được chấp nhận khi hỏi đúng mã; 27 bản ghi `unverified` vẫn bị loại. Đây là khả năng chọn nguồn, không phải chấm độ đúng pháp lý. |
| Nguồn đầu vào model cho nhóm lỗi ban đầu | Đạt | Q015 làm đối chứng; Q008, Q016, Q018, Q046, Q077, Q086 giữ được các nguồn biển cần thiết, nguyên văn `moTa` khớp dữ liệu. |
| Nguồn biển khi hỏi kèm điều luật | Đạt | Q006, Q033, Q034, Q037, Q079, Q080 không còn mất nguồn biển do bộ lọc văn bản/tọa độ; Q037 giữ được mô tả chung của P.131. |
| Nguồn chính xác trong câu hỏi nhiều biển + điều luật | Đạt | Giữ P.130, P.131a cùng khoản 4 Điều 6 Nghị định 168/2024 trong giới hạn `top_k`; bộ lọc điều luật vẫn loại điều không khớp. |
| Bộ test retriever hiện có | 13/13 test đạt | Vector targets, đọc node, nguyên văn, giới hạn, dedup, expansion và transport. |
| Kiểm tra cú pháp | Đạt | Compile/parse 3 file Python đã sửa, không khởi tạo runtime hoặc sinh pycache. |
| Kiểm tra diff | Đạt | `git diff --ignore-submodules=all --check` cho 3 file source đã sửa. |
| Suite solver đầy đủ | Chưa chạy được | Host có Python 3.11, guard yêu cầu 3.10.16; Docker đang tắt. Không bỏ guard để chạy bằng runtime sai phiên bản. |

Lệnh kiểm tra đã dùng:

```powershell
python -B D:\study\caoDATA-workspace\sign-filter-20261127\test_sign_filter.py
python -B -m unittest discover -s tests/retriever -p test_retriever.py -v
git diff --ignore-submodules=all --check -- kag/legal_solver.py kag/retriever/retriever.py kag/http_api/artifacts.py
```

Các kiểm thử tạm chạy retriever/codec thật và trích các hàm solver thuần từ source để kiểm tra độc lập trên Python hiện có. Chúng không khởi động KAG upstream, không thay bootstrap, không truy cập provider hoặc sửa graph. Kết quả này không thay thế suite solver trên runtime pin.

Đã rà soát riêng các callers và thay đổi source: bổ sung kiểm thử cho việc giữ nguồn điều luật khi lấy nhiều biển, và ngăn metadata legacy vượt bộ lọc sai mã. Sau khi sửa các điểm này, kiểm thử tạm được chạy lại độc lập: 21/21 đạt, không còn phát hiện cần sửa trong phạm vi rà soát.

## 7. Áp dụng và giới hạn còn lại

- Mã KAG được `COPY` vào Docker image trong [Dockerfile](../docker/kag-api/Dockerfile#L15). Khi áp dụng bản sửa cần build và tạo lại container từ source mới; chỉ restart container cũ không cập nhật mã.
- Với Docker đã bật và cấu hình hiện có, có thể áp dụng service bằng `docker compose up -d --build kag-api`. Lệnh này chưa được chạy trong task.
- Không cần dựng graph hoặc embed lại để áp dụng các thay đổi chọn/lọc nguồn này. Không có thao tác thay đổi hay xóa dữ liệu graph, embeddings hoặc volumes.
- Chưa xác nhận code trong image của lần benchmark 24/11; checkpoint có đánh dấu source local đã thay đổi nên commit ID không xác định đầy đủ nội dung image lúc chạy.
- Chưa gọi lại model hoặc chạy lại benchmark 100 câu sau sửa. Chưa công bố tỷ lệ ANSWERED/ABSTAIN mới, độ đúng nội dung, độ đầy đủ điều kiện/ngoại lệ hoặc độ chính xác trích dẫn sau sửa.
- Q086 dù lấy được mô tả P.127 vẫn thiếu số ghi trên biển; xử lý đúng cuối cùng phải yêu cầu làm rõ hoặc nêu rõ chưa đủ dữ kiện, không tự chọn một giới hạn tốc độ.
