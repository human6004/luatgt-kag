# Sáu nguyên nhân làm giảm Correctness và cách xử lý

Các khối code đề xuất ở mục 1 và 2 dẫn theo vị trí trước khi sửa. Mục 3, mục 5 và mục 6 dẫn tới các dòng của bản sửa trong code hiện tại.

## Phần đã sửa – Điều chỉnh trong báo cáo

### 1. Bộ kiểm tra số loại câu trả lời ghi đúng Điều, Khoản

**Ví dụ Q051.** Câu hỏi yêu cầu nêu nghĩa vụ đội mũ, cài quai và căn cứ xử phạt. GPT Sol dẫn đủ ba nhóm căn cứ nhưng phần trả lời chỉ liệt kê điều khoản rồi hỏi lại tình huống. Khi chạy riêng bộ kiểm tra với hai nguồn đã lưu, bản nháp dẫn bằng `[1]`, `[2]` được giữ. Bản nháp có cùng nội dung nhưng ghi rõ “khoản 2 Điều 33 Luật 36/2024/QH15” và “điểm h khoản 2 Điều 7 Nghị định 168/2024/NĐ-CP” rơi vào `related`. Lần chạy gốc chỉ lưu đáp án cuối nên chưa xác nhận được nội dung bản nháp khi đó. [Q051](../../data/benchmark.json#L2220)

**Vị trí lỗi.** Trong [`kag/legal_solver.py:765`](../../../kag/legal_solver.py#L765), `_direct_result()` xử lý ký hiệu `[n]` rồi dùng `_answer_numbers()` quét phần chữ. Số điều và số hiệu văn bản bị yêu cầu xuất hiện trong nguyên văn đoạn trích, dù chúng đã có trong thông tin định danh của nguồn. Khi mọi đoạn đều bị loại, hàm trả danh sách nguồn ở [dòng 782](../../../kag/legal_solver.py#L782).

**Cách giải quyết đã chốt.** Kiểm tra ký hiệu `[n]` theo danh sách nguồn. Kiểm tra số hiệu, Điều, Khoản và Điểm theo thông tin định danh của nguồn được dẫn trong đoạn. Sau khi khớp cả cụm tham chiếu, loại riêng cụm đó khỏi chuỗi đem đi kiểm tra số. Tiền phạt, điểm trừ, thời hạn và các số liệu khác tiếp tục được kiểm tra theo đoạn trích. Câu trả lời hiển thị vẫn dùng nguyên văn bản nháp đã kiểm tra.

#### Số câu và lượt lỗi

Đã tái hiện lỗi kiểm tra số trên **1 câu, Q051**, bằng câu trả lời mẫu và nguồn đã lưu của GPT Sol. Dữ liệu benchmark ghi nhận **61 lượt FAIL ở chế độ `related`**, trên **36 câu khác nhau** theo bảng chấm đã tổng hợp. Đây là số lượt có triệu chứng chỉ liệt kê nguồn rồi hỏi lại. Chưa có bản nháp để xác nhận lỗi kiểm tra số cho từng lượt; ví dụ Q069 thuộc nhóm này nhưng đã xác định có lỗi truy xuất.

| Model | Lượt FAIL ở chế độ `related` | Câu |
| --- | ---: | --- |
| Claude Opus 5.5 | 14 | Q009, Q030, Q031, Q041, Q044, Q051, Q058, Q067, Q069, Q083, Q092, Q094, Q096, Q098 |
| Claude Sonnet 5.5 | 20 | Q007, Q024, Q027, Q030, Q031, Q038, Q044, Q050, Q051, Q058, Q060, Q065, Q066, Q069, Q077, Q079, Q082, Q083, Q094, Q096 |
| DeepSeek Flash | 13 | Q033, Q047, Q051, Q066, Q067, Q069, Q077, Q083, Q084, Q093, Q096, Q098, Q100 |
| GPT Sol 6.2 | 13 | Q008, Q009, Q026, Q035, Q040, Q041, Q051, Q063, Q067, Q069, Q085, Q092, Q094 |
| Qwen 3.5 4B Local | 1 | Q094 |

#### Code đề xuất

**Thêm trước `_direct_result()` tại [`kag/legal_solver.py:728`](../../../kag/legal_solver.py#L728).** Đoạn dưới xử lý cách viết “Điều 33”, “khoản 2 Điều 33” và cách ghi kèm số hiệu văn bản như Q051.

```python
_ANSWER_LEGAL_REFERENCE = re.compile(
    r'\b(?:điểm\s+(?P<diem_letter>[a-zđ])\s+)?'
    r'(?:khoản\s+(?P<khoan_number>\d+[a-zđ]?)\s+)?'
    r'điều\s+(?P<dieu_number>\d+[a-zđ]?)'
    r'(?:\s+(?:của\s+)?(?:luật|nghị định|thông tư|văn bản hợp nhất)'
    r'(?:\s+số)?\s+(?P<document>' + _DOCUMENT.pattern + r'))?\b',
    re.I,
)


def _cited_reference_matches(match, used, rows, documents):
    fields = match.groupdict()
    document = fields.pop('document')
    for number in used:
        item = rows[int(number) - 1][0]
        if not item['unit_id'] or item['sign_id']:
            continue
        if document and not document_number_matches(documents[item['doc_id']], document):
            continue
        if all(
            value is None
            or value.casefold() == str(item['metadata'].get(key) or '').casefold()
            for key, value in fields.items()
        ):
            return True
    return False
```

**Thay khối từ `prose = ...` đến hết `legal_trace('direct.section_removed', ...)` tại [dòng 765](../../../kag/legal_solver.py#L765).**

```python
        prose = _MARKER.sub(' ', cleaned)
        references_valid = all(
            _cited_reference_matches(match, used, rows, payload['documents'])
            for match in _ANSWER_LEGAL_REFERENCE.finditer(prose)
        )
        numeric_prose = _ANSWER_LEGAL_REFERENCE.sub(' ', prose) if references_valid else prose
        missing = _answer_numbers(numeric_prose) - question_numbers.union(
            *(sources[n] for n in used)
        )
        selected.update(used)
        if used and prose.strip(' .!?:;-\t\n') and references_valid and not missing:
            cited.update(used)
            sections.append(cleaned)
        else:
            reason = 'no_valid_citation'
            if used:
                reason = 'unsupported_numbers' if references_valid else 'unsupported_legal_reference'
            legal_trace(
                'direct.section_removed', text=text, missing=sorted(map(str, missing)),
                reason=reason,
            )
```

**Kiểm tra mục tiêu.** Chạy Q051 với hai nguồn đã lưu. Đoạn ghi “khoản 2 Điều 33 Luật 36/2024/QH15” phải được giữ khi dẫn đúng nguồn. Đổi thành “Điều 34” phải loại đoạn dù số 34 có tình cờ xuất hiện trong trích dẫn. Đổi mức phạt sang “900.000 đồng” phải loại đoạn do thiếu căn cứ cho số tiền.

### 2. Bộ nhận diện số điều bỏ sót câu hỏi gõ không dấu

**Ví dụ Q069.** Cụm `Dieu 56` trong câu hỏi gõ không dấu từng bị bộ nhận diện bỏ sót. Lỗi tìm nhầm nguồn của cùng câu này được mô tả ở mục 3. [Q069](../../data/benchmark.json#L3031)

**Vị trí lỗi.** Mẫu `_REFERENCE` ở [`kag/legal_prompts.py:555`](../../../kag/legal_prompts.py#L555) nhận `Điều 56` nhưng bỏ sót `Dieu 56`. Hàm `_reference_bindings()` tại [dòng 581](../../../kag/legal_prompts.py#L581) vì thế không truyền số điều cho bước lọc ở [`kag/legal_solver.py:707`](../../../kag/legal_solver.py#L707). Đã kiểm tra trực tiếp hai cách gõ với mẫu hiện tại. Chưa có trace để xác nhận Điều 56 xuất hiện trong tập nguồn truy xuất ban đầu ở lần chạy cũ.

**Cách giải quyết đã chốt.** Dùng chuẩn hóa Unicode có sẵn trong Python để tạo dạng không dấu cho ba từ khóa cấu trúc `Điều`, `khoản` và `điểm`. Nhận cả hai dạng và đưa từ khóa về dạng chuẩn trước khi tạo ràng buộc. Số điều, số khoản, ký hiệu điểm, mã văn bản và nguyên văn nguồn giữ theo giá trị gốc. Vì hai ký hiệu `điểm d` và `điểm đ` có thể mơ hồ khi người dùng bỏ dấu, đoạn đề xuất giữ nguyên ký hiệu người dùng đã nhập.

#### Số câu và lượt lỗi

- **Q069** tái hiện lỗi nhận diện `Dieu 56` khi gõ không dấu. Tính riêng lỗi nhận diện, chưa xác định được bao nhiêu lượt benchmark bị ảnh hưởng.
- **Q005** cũng tái hiện lỗi chuẩn hóa khi “Khoan 4” đứng trước “Dieu 2”. Bốn model cloud đã trích đúng khoản 4 Điều 2 trong checkpoint, nên Q005 được ghi là ca kiểm thử bổ sung. Chưa xác nhận lỗi này làm sai nguồn cho câu nào khác.

#### Code đề xuất

**Thay dòng khai báo `_REFERENCE` tại [`kag/legal_prompts.py:555`](../../../kag/legal_prompts.py#L555) bằng đoạn sau.** File đã import `normalize` từ `unicodedata`.

```python
def _fold_reference_keyword(text):
    return re.sub(r'[\u0300-\u036f]', '', normalize('NFD', text.casefold())).replace('đ', 'd')


_REFERENCE_LABELS = {
    _fold_reference_keyword(label): label for label in ('Điều', 'khoản', 'điểm')
}


def _reference_word(label):
    return rf'(?:{label}|{_fold_reference_keyword(label)})'


_REFERENCE = re.compile(
    rf'\b(?:{_reference_word("Điều")}\s+\d+[a-zđ]?'
    rf'|{_reference_word("khoản")}\s+\d+[a-zđ]?'
    rf'|{_reference_word("điểm")}\s+[a-zđ])\b',
    re.I,
)


def _reference_text(match):
    word, locator = match.group().split(maxsplit=1)
    return f'{_REFERENCE_LABELS[_fold_reference_keyword(word)]} {locator}'
```

**Sửa bốn chỗ đọc kết quả của mẫu này.**

| Dòng gốc | Thay bằng |
|---|---|
| [568](../../../kag/legal_prompts.py#L568) | `'references': {_reference_text(match) for match in _REFERENCE.finditer(text)},` |
| [588](../../../kag/legal_prompts.py#L588) | `articles = [match for match in references if _reference_text(match).casefold().startswith('điều')]` |
| [600](../../../kag/legal_prompts.py#L600) | `reference = _reference_text(match).casefold()` |
| [606](../../../kag/legal_prompts.py#L606) | `future = next((m for m in references[index+1:] if _reference_text(m).casefold().startswith('điều')), None)` |

**Kiểm tra mục tiêu.** Cả `Điều 56` và `Dieu 56` phải sinh cùng ràng buộc số điều. Lỗi thiếu Điều 56 trong tập kết quả truy xuất được xử lý ở mục 3. Chạy thêm trường hợp `điểm d` và `điểm đ` để xác nhận mã điểm trong hai đầu vào vẫn khác nhau.

### 3. Bỏ qua tra theo số điều khi câu hỏi chưa có số hiệu luật

**Lỗi quan sát được.** Code cũ trong `_exact_keys()` bỏ qua bước tra theo số điều nếu thiếu số hiệu văn bản. Câu hỏi kiểu “Điều này nằm trong luật nào?” thường chưa có số hiệu vì đó là thông tin cần tìm. Khi chỉ dựa vào tìm kiếm ngữ nghĩa, WebApp bản cũ xếp Điều 50 đứng đầu và thiếu Điều 56 trong 10 kết quả đầu của Q069. Việc thêm dấu giúp nhận ra số điều ở mục 2. Lỗi truy xuất ở mục này vẫn có thể xảy ra khi câu hỏi đã có dấu.

- **Lỗi trong code.** Điều kiện cũ `if not document or not article` thoát sớm dù đã nhận ra số điều.
- **Hệ quả trong kết quả.** Tìm kiếm ngữ nghĩa trả đoạn gần chủ đề về giấy tờ ở Điều 50. Nguồn đúng ở khoản 1 Điều 56 không có trong tập kết quả truy xuất đã kiểm tra, nên câu trả lời đã lưu dẫn nhầm điều.

#### Số câu và lượt lỗi

| Câu đã xác minh | Lượt dẫn sai | Model | Nguồn trong kết quả đã lưu | Nguồn chuẩn |
| --- | ---: | --- | --- | --- |
| [Q069](../../data/benchmark.csv#L70) | 4 | Claude Opus 5.5, Claude Sonnet 5.5, DeepSeek Flash, GPT Sol 6.2 | Cả bốn dẫn Điều 50 | Khoản 1 Điều 56 trong Luật 36/2024/QH15 hoặc bản hợp nhất 55/VBHN-VPQH |

**Tổng đã xác minh là 1 câu, 4 lượt trên 4 model.** Qwen 3.5 4B Local trả `UNAVAILABLE` ở Q069. Q005 là ca kiểm thử thêm vì cũng hỏi số luật, nhưng cả bốn model cloud đã dẫn đúng khoản 4 Điều 2 trong kết quả cũ. Chưa xác minh câu nào khác dẫn sai nguồn do lỗi này.

#### Cách sửa và vị trí code

| Vị trí | Thay đổi đã làm |
| --- | --- |
| [`kag/retriever/retriever.py:200`](../../../kag/retriever/retriever.py#L200) | Chỉ dừng tra theo số điều khi thiếu số điều. Nếu có số điều mà chưa có số luật, gọi `_law_identity_source()` tại [dòng 213](../../../kag/retriever/retriever.py#L213). |
| [`kag/retriever/retriever.py:122`](../../../kag/retriever/retriever.py#L122) | `_law_identity_source()` nhận dạng câu hỏi muốn biết luật nào và lọc các đoạn thuộc văn bản loại Luật theo đúng số điều, khoản hoặc điểm nếu có. |
| [`kag/retriever/retriever.py:148`](../../../kag/retriever/retriever.py#L148) | Xếp hạng theo số cặp từ liên tiếp trùng giữa câu hỏi và đoạn nguồn. Ứng viên cần ít nhất hai cặp trùng. Nếu nhiều luật đồng hạng cao nhất hoặc chưa đủ căn cứ, bước tìm kiếm thông thường tiếp tục xử lý. |
| [`kag/retriever/retriever.py:216`](../../../kag/retriever/retriever.py#L216) và [dòng 234](../../../kag/retriever/retriever.py#L234) | Lấy điều khoản khớp và cấp cha của nó rồi bổ sung các đoạn này vào tập kết quả truy xuất. |

Bản sửa dùng logic chung cho câu hỏi muốn xác định luật theo điều khoản và nội dung. Kiểm thử riêng đã tìm được `36_2024_QH15::D56::K1` cho Q069 cả có dấu lẫn không dấu. Câu trả lời cuối trên WebApp với bản sửa này chưa được xác nhận.

### 5. Bộ kiểm tra loại số hiệu văn bản đứng riêng dù trích đúng nguồn

**Ví dụ Q005 và Q069.** Hai câu hỏi điều khoản nằm trong luật nào. Câu trả lời đúng chỉ cần nêu tên và số hiệu **Luật 36/2024/QH15** rồi dẫn nguồn. Khi dùng đáp án chuẩn và đoạn nguồn thực trong corpus, cả hai từng bị chuyển sang `related` dù nguồn trích dẫn thuộc đúng luật. [Q005](../../data/benchmark.csv#L6) · [Q069](../../data/benchmark.csv#L70)

**Vị trí lỗi.** Trong `_direct_result()`, mẫu `_ANSWER_LEGAL_REFERENCE` trước đây chỉ xác minh số hiệu trong một cụm có `Điều <số>`. Khi số hiệu đứng riêng, `_answer_numbers()` tách `36/2024/QH15` thành các số và đòi chúng xuất hiện trong nguyên văn đoạn trích. Số hiệu thực tế nằm trong thông tin định danh của văn bản được dẫn. [Mẫu tham chiếu trong legal_solver.py](../../../kag/legal_solver.py#L729) · [Bước kiểm tra trong legal_solver.py](../../../kag/legal_solver.py#L830)

**Cách giải quyết đã chốt.** Với đoạn trả lời nêu số hiệu mà không nêu Điều, Khoản hoặc Điểm, đối chiếu từng số hiệu với `so_hieu` hoặc `official_so_hieu` của các nguồn mà chính đoạn đó dẫn. Chỉ bỏ cụm số hiệu khỏi chuỗi đem đi kiểm tra số sau khi tất cả số hiệu khớp. Phần còn lại của đoạn vẫn qua kiểm tra số liệu và trích dẫn như trước.

#### Số câu và lượt lỗi

Đã tái hiện trên **2 câu, Q005 và Q069**, mỗi câu một lần với đáp án chuẩn và nguồn đúng. Chưa xác định số lượt trong các checkpoint cũ bị ảnh hưởng bởi riêng lỗi này.

#### Code đã sửa

**Thêm tại [`kag/legal_solver.py:830`](../../../kag/legal_solver.py#L830), trong `_direct_result()`, ngay trước khi tính `missing`.**

```python
        document_numbers = _DOCUMENT.findall(prose)
        if references_valid and document_numbers and not material_constraints(prose)['references']:
            cited_documents = [payload['documents'][rows[int(n) - 1][0]['doc_id']] for n in used]
            references_valid = all(
                any(document_number_matches(doc, number) for doc in cited_documents)
                for number in document_numbers
            )
            if references_valid:
                numeric_prose = _DOCUMENT.sub(' ', numeric_prose)
```

**Kiểm tra mục tiêu.** Q005 và Q069 giữ được đáp án chuẩn cùng trích dẫn đúng. Dạng số hiệu trong ngoặc và số hiệu văn bản hợp nhất cũng qua kiểm tra khi dẫn đúng nguồn. Số hiệu sai, trích nhầm văn bản, thiếu trích dẫn hoặc thêm số tiền không có căn cứ vẫn bị loại. Ca Q051 giữ được cả hai đoạn đúng và loại riêng đoạn ghi sai điều hoặc sai mức phạt. Kết quả này được kiểm tra trực tiếp ở bộ xác minh.

### 6. Mất liên kết điểm với khoản khi câu hỏi gõ không dấu

**Ví dụ Q029.** Câu hỏi có cụm `diem h khoan 2 Dieu 7`. Parser nhận được từng phần, nhưng trước bản sửa nó gắn **điểm h** với **Điều 7** mà bỏ mất **khoản 2**. Dạng `điểm h khoản 2 Điều 7` tạo đủ liên kết. Prompt cũ có thể tạo truy vấn tìm nguồn có dấu, còn câu hỏi chính ở lượt đầu luôn bị đặt lại thành câu gốc. [Q029](../../data/benchmark.csv#L30)

**Vị trí lỗi.** `_reference_bindings()` từng lấy nguyên văn các từ đi sau điểm rồi so với `khoản`. Vì `khoan` thiếu dấu, phép so không khớp dù bộ nhận diện đã tìm thấy từ khóa. Bước `chat_context()` trước đây chỉ dùng câu gốc ở lượt đầu, kể cả khi model đã khôi phục dấu đúng. [legal_prompts.py](../../../kag/legal_prompts.py#L644) · [runtime.py](../../../kag/http_api/runtime.py#L1664)

**Cách giải quyết đã chốt.** Chuẩn hóa từ khóa bằng `_reference_text()` trước khi xác định khoản cha. Ở lượt đầu, yêu cầu model trả câu có dấu trong `question`. Chỉ chuyển bản này sang tra cứu khi giữ nguyên chữ, thứ tự, dấu câu, các dấu đã có và các định danh pháp lý. Nếu kiểm tra không đạt, dùng câu gốc. WebApp tiếp tục lưu câu người dùng đã nhập. Luồng viết lại theo ngữ cảnh hội thoại tiếp tục dùng bộ kiểm tra hiện có.

#### Số câu và lượt lỗi

Đã rà **100 câu** và xác nhận **1 câu, Q029**, tái hiện lỗi điểm mất khoản cha khi gõ không dấu. Chưa xác định bao nhiêu lượt trong checkpoint cũ bị lỗi vì riêng nguyên nhân này. Q069 dùng làm ca đối chứng khôi phục dấu.

#### Code đã sửa

| Vị trí | Thay đổi |
| --- | --- |
| [`kag/legal_prompts.py:646`](../../../kag/legal_prompts.py#L646) | Chuẩn hóa từ khóa của các tham chiếu đứng sau điểm trước khi tìm `khoản`. |
| [`kag/http_api/runtime.py:754`](../../../kag/http_api/runtime.py#L754) | `_accent_only_question()` đối chiếu hai câu sau khi bỏ dấu, bảo vệ dấu đã có và kiểm tra số, mã, Điều, Khoản, Điểm. |
| [`kag/http_api/runtime.py:1534`](../../../kag/http_api/runtime.py#L1534) | Bổ sung hướng dẫn trả bản có dấu trong `question` ở lượt đầu, giữ nguyên thứ tự từ và dấu câu. |
| [`kag/http_api/runtime.py:1664`](../../../kag/http_api/runtime.py#L1664) | Dùng câu có dấu khi đối chiếu đạt. Dùng lại câu gốc nếu đối chiếu không đạt. |

**Sửa phần tìm khoản cha trong `_reference_bindings()`.**

```python
                    following = (_reference_text(m).casefold() for m in references[index+1:])
                    parent = clause or next((value for value in following if value.startswith('khoản')), None)
```

**Kiểm tra mục tiêu.** Q029 có dấu lẫn không dấu đều phải đọc được đúng **điểm h khoản 2 Điều 7**. Bản thêm dấu hợp lệ được dùng làm câu truy vấn chính. Bản đổi khoản, ký hiệu điểm hoặc mã biển báo, bỏ phủ định, tự thêm số hiệu luật hay đổi một từ vốn đã có dấu phải bị loại. Đối chiếu ký tự bảo vệ dữ kiện đã ghi. Với một từ hoàn toàn không dấu có nhiều cách hiểu, prompt yêu cầu giữ nguyên khi model chưa chắc.

**Kết quả kiểm thử.** GPT Sol 6.2 trả bản có dấu hợp lệ cho Q029 và parser giữ đủ điểm, khoản, điều. Kiểm thử riêng `chat_context()` xác nhận câu gốc được dùng lại khi bản viết lại đổi khoản, đổi điểm, thêm số hiệu nghị định hoặc bỏ phủ định. Lượt kiểm thử dùng code hiện tại trong tiến trình tạm, chưa chạy câu trả lời cuối qua WebApp.








------------------------------------------------------------------------------------------------

# Phần chưa sửa – Hạn chế và hướng phát triển

### 4. Từ chối vì thiếu nguồn ở câu có đáp án chuẩn

**Lỗi quan sát được.** Benchmark yêu cầu `ANSWER`, nhưng WebApp trả `KAG_ABSTAINED` với lý do `no_source` và không trả trích dẫn. Có **13 lượt trên 6 câu** trong các checkpoint đã lưu.

| Câu | Lượt | Model trả `no_source` |
| --- | ---: | --- |
| Q031 | 2 | DeepSeek Flash, GPT Sol 6.2 |
| Q048 | 1 | Claude Sonnet 5.5 |
| Q071 | 1 | DeepSeek Flash |
| Q073 | 4 | Claude Opus 5.5, Claude Sonnet 5.5, DeepSeek Flash, Qwen 3.5 4B Local |
| Q081 | 4 | Claude Opus 5.5, Claude Sonnet 5.5, DeepSeek Flash, Qwen 3.5 4B Local |
| Q085 | 1 | Qwen 3.5 4B Local |

**Ví dụ Q073 và Q081.** Q073 cần đối chiếu biển P.127 với quy định giữ khoảng cách. Q081 cần đối chiếu biển P.128 với quy định sử dụng còi để báo hiệu vượt. GPT Sol trả lời cả hai và dẫn nguồn về biển báo lẫn luật trong checkpoint, nên có thể dùng hai lượt này để đối chiếu với bốn model trả `no_source`.

**Xác định bước lỗi.** Kết quả cuối chưa đủ để xác định bước rơi nguồn. Cần đối chiếu ba chỗ trên cùng một lượt chạy gồm nguồn truy xuất ban đầu, nguồn còn lại sau lọc và nguồn gửi vào model. Nếu chưa truy ra đoạn đúng, kiểm tra truy xuất. Nếu đã truy được nhưng mất trước khi gửi, kiểm tra bộ lọc và khâu chọn nguồn. Nếu model đã nhận đủ căn cứ mà vẫn chọn `no_source`, kiểm tra bước sinh và xác minh câu trả lời. Chưa chốt sửa code cho nhóm này.

### Giới hạn còn lại của mục 3

Nhánh tra theo số điều hiện nhận các cách hỏi như “luật nào” và “luật số bao nhiêu”. Khi đổi Q069 thành “thuộc văn bản nào?” hoặc “nằm trong luật số mấy?”, nhánh này chưa kích hoạt và hệ thống tiếp tục tìm kiếm thông thường. Giữ hành vi hiện tại cho đợt benchmark để quan sát độ nhạy với cách diễn đạt ở từng cấu hình model. Hướng phát triển là mở rộng nhận diện ý định hỏi số hiệu và kiểm thử các cách diễn đạt tương đương trên cùng câu hỏi. [Điều kiện kích hoạt trong retriever.py](../../../kag/retriever/retriever.py#L126)

## Ghi chú đối chiếu

Danh sách nhóm 1 dựa trên các lượt `FAIL` được tổng hợp khi chấm Correctness. Các nhóm còn lại dùng [benchmark chuẩn](../../data/benchmark.json) và [checkpoint của năm model](../../evaluation/) để đối chiếu. Một lượt có thể xuất hiện ở nhiều nhóm, ví dụ Q069 vừa dẫn sai nguồn vừa rơi vào `related`.
