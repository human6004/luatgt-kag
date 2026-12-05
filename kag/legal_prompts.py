"""Vietnamese legal references and request traces."""
import asyncio
import re
from unicodedata import normalize
from contextvars import ContextVar
from contextlib import contextmanager
from time import perf_counter

_UNSOURCED_LEGAL = re.compile(
    r'\b(?:điều|khoản|trừ\s+điểm|điểm\s+giấy\s+phép|đồng|phạt|tước|giữ\s+xe|nghị\s+định|thông\s+tư|luật|vnđ|vnd|triệu|tỷ|tỉ|nghìn|ngàn)\b|₫', re.I)
_SEARCH_SANCTIONS = ('bao nhiêu tiền', 'bao nhiêu điểm', 'mấy điểm', 'bị phạt', 'mức phạt', 'xử phạt',
                     'bị trừ bao nhiêu điểm', 'bị trừ mấy điểm', 'bị trừ điểm', 'trừ bao nhiêu điểm', 'trừ mấy điểm',
                     'phạt tiền', 'phạt', 'trừ điểm giấy phép lái xe', 'trừ điểm gplx', 'trừ điểm',
                     'tước quyền sử dụng giấy phép lái xe', 'tước quyền sử dụng gplx', 'tước giấy phép lái xe',
                     'tước giấy phép', 'tước bằng', 'tước', 'giữ bằng')
_SEARCH_SANCTION = re.compile(r'\b(?:'+'|'.join(map(re.escape, sorted(_SEARCH_SANCTIONS,key=len,reverse=True)))+r')\b', re.I)
_LEGAL_TRACE = ContextVar('legal_trace', default=None)
_CHAT_PROGRESS = ContextVar('chat_progress', default=None)
_CHAT_ANSWER = ContextVar('chat_answer', default=None)


def chat_progress(stage, status, detail, sources=(), *, step_id=None):
    sink = _CHAT_PROGRESS.get()
    if sink is not None:
        sink(stage, status, detail, sources, step_id or stage)


def chat_answer(kind, **data):
    sink = _CHAT_ANSWER.get()
    if sink is not None:
        sink(kind, data)


_JSON_ESCAPES = {'"': '"', '\\': '\\', '/': '/', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t'}


class JsonFieldStreamer:
    """RFC 8259 incremental extractor for top-level JSON string fields."""

    def __init__(self, watch, *, on_delta, on_field_end=None, track_nonempty=()):
        self.watch = set(watch)
        self.on_delta = on_delta
        self.on_field_end = on_field_end
        self.track_nonempty = set(track_nonempty)
        self.seen_nonempty = set()
        self.broken = False
        self._started = False
        self._depth = 0
        self._expect = 'key_or_end'
        self._in_string = False
        self._string_role = None  # 'key' | 'value' | 'skip'
        self._escape = False
        self._unicode = None
        self._high_surrogate = None
        self._key_chars = []
        self._current_key = None

    def _emit_char(self, ch, buf):
        if self._string_role == 'key':
            self._key_chars.append(ch)
        elif self._string_role == 'value':
            if self._current_key in self.track_nonempty and ch.strip():
                self.seen_nonempty.add(self._current_key)
            if self._current_key in self.watch:
                buf.append(ch)

    def _flush_surrogate(self, buf):
        self._high_surrogate = None

    def feed(self, text):
        if not text or self.broken:
            return
        buf = []
        for ch in text:
            if not self._started:
                if ch == '{':
                    self._started = True
                    self._depth = 1
                    self._expect = 'key_or_end'
                continue
            if self._depth == 0:
                continue
            if self._in_string:
                if self._unicode is not None:
                    if ch in '0123456789abcdefABCDEF':
                        self._unicode.append(ch)
                        if len(self._unicode) == 4:
                            code = int(''.join(self._unicode), 16)
                            self._unicode = None
                            if 0xD800 <= code <= 0xDBFF:
                                self._flush_surrogate(buf)
                                self._high_surrogate = code
                            elif 0xDC00 <= code <= 0xDFFF and self._high_surrogate is not None:
                                combined = 0x10000 + ((self._high_surrogate - 0xD800) << 10) + (code - 0xDC00)
                                self._high_surrogate = None
                                self._emit_char(chr(combined), buf)
                            elif not (0xDC00 <= code <= 0xDFFF):
                                self._flush_surrogate(buf)
                                self._emit_char(chr(code), buf)
                    else:
                        self.broken = True
                        break
                    continue
                if self._escape:
                    self._escape = False
                    if ch == 'u':
                        self._unicode = []
                    elif ch in _JSON_ESCAPES:
                        self._flush_surrogate(buf)
                        self._emit_char(_JSON_ESCAPES[ch], buf)
                    else:
                        self.broken = True
                        break
                    continue
                if ch == '\\':
                    self._escape = True
                    continue
                self._flush_surrogate(buf)
                if ch == '"':
                    role = self._string_role
                    key = self._current_key
                    if buf and role == 'value' and key in self.watch:
                        self.on_delta(key, ''.join(buf))
                        buf.clear()
                    self._in_string = False
                    self._string_role = None
                    if role == 'key':
                        self._current_key = ''.join(self._key_chars)
                        self._key_chars.clear()
                        self._expect = 'colon'
                    elif role == 'value':
                        if self.on_field_end is not None and key in self.watch:
                            self.on_field_end(key)
                        self._expect = 'comma_or_end'
                    continue
                self._emit_char(ch, buf)
                continue

            if ch in ' \t\r\n':
                continue
            if self._depth > 1:
                if ch == '"':
                    self._in_string = True
                    self._string_role = 'skip'
                elif ch in '{[':
                    self._depth += 1
                elif ch in '}]':
                    self._depth -= 1
                    if self._depth == 1:
                        self._expect = 'comma_or_end'
                continue

            # depth == 1
            if self._expect == 'key_or_end':
                if ch == '"':
                    self._in_string = True
                    self._string_role = 'key'
                    self._key_chars.clear()
                elif ch == '}':
                    self._depth = 0
                else:
                    self.broken = True
                    break
            elif self._expect == 'colon':
                if ch == ':':
                    self._expect = 'value'
                else:
                    self.broken = True
                    break
            elif self._expect == 'value':
                if ch == '"':
                    self._in_string = True
                    self._string_role = 'value'
                elif ch in '{[':
                    self._depth += 1
                elif ch == ',':
                    self._expect = 'key_or_end'
                elif ch == '}':
                    self._depth = 0
                else:
                    # Primitive value (number, true, false, null)
                    self._expect = 'primitive'
            elif self._expect == 'primitive':
                if ch == ',':
                    self._expect = 'key_or_end'
                elif ch == '}':
                    self._depth = 0
            elif self._expect == 'comma_or_end':
                if ch == ',':
                    self._expect = 'key_or_end'
                elif ch == '}':
                    self._depth = 0
                else:
                    self.broken = True
                    break
        if buf and self._string_role == 'value' and self._current_key in self.watch:
            self.on_delta(self._current_key, ''.join(buf))


class DirectAnswerStreamer:
    """RFC 8259 incremental extractor for DirectAnswerPipeline draft prose (answer, cases, clarification).

    Strips raw citation markers like [1] or [1, 2] during draft streaming so unverified
    and un-renumbered indices never flash on screen before legal verification completes.
    """

    def __init__(self, on_delta):
        self._on_delta = on_delta
        self._started = False
        self._depth = 0
        self._stack = []  # container kinds: '{' or '['
        self._in_string = False
        self._escape = False
        self._unicode = None
        self._high_surrogate = None
        self._str_buf = []
        self._expect_key = []  # per-object-depth bool: next string is a key
        self._keys = []  # per-object-depth current key name
        self._in_cases = False
        self._case_index = 0
        self._emitted_any = False
        self._cite_hold = ''
        self._text_buf = []

    def _active_target(self):
        # Top-level {"answer": "...", "clarification": "..."}
        if len(self._stack) == 1 and self._stack[0] == '{' and not self._expect_key[-1]:
            key = self._keys[-1]
            if key in ('answer', 'clarification'):
                return key
        # Case item inside top-level "cases": [{"label": "...", "answer": "..."}]
        if (self._in_cases and len(self._stack) == 3 and self._stack == ['{', '[', '{']
                and not self._expect_key[-1]):
            key = self._keys[-1]
            if key in ('label', 'answer'):
                return 'case_' + key
        return None

    def _emit_clean(self, text, *, flush=False):
        if not text and not flush:
            return
        out = []
        for ch in text:
            if self._cite_hold:
                if ch == ']' and any(c.isdigit() for c in self._cite_hold):
                    if self._text_buf and self._text_buf[-1] == ' ':
                        self._text_buf.pop()
                    self._cite_hold = ''
                    continue
                if ch in '0123456789, ' and len(self._cite_hold) < 24:
                    self._cite_hold += ch
                    continue
                # Not a citation marker — release held characters intact.
                out.append(self._cite_hold)
                self._cite_hold = ''
            if ch == '[':
                self._cite_hold = '['
                continue
            out.append(ch)
        if flush and self._cite_hold:
            out.append(self._cite_hold)
            self._cite_hold = ''
        if out:
            self._text_buf.extend(out)
        if self._text_buf and (flush or len(self._text_buf) >= 12 or self._text_buf[-1] in ' \n.,!?;:'):
            chunk = ''.join(self._text_buf)
            self._text_buf.clear()
            if chunk:
                self._emitted_any = True
                self._on_delta(chunk)

    def _push_char(self, ch, target):
        if target is None:
            if self._expect_key and self._expect_key[-1]:
                self._str_buf.append(ch)
        else:
            self._str_buf.append(ch)

    def feed(self, text):
        if not text:
            return
        for ch in text:
            if not self._started:
                if ch == '{':
                    self._started = True
                    self._stack = ['{']
                    self._expect_key = [True]
                    self._keys = [None]
                continue
            if not self._stack:
                continue
            if self._in_string:
                target = self._active_target()
                if self._unicode is not None:
                    if ch in '0123456789abcdefABCDEF':
                        self._unicode.append(ch)
                        if len(self._unicode) == 4:
                            code = int(''.join(self._unicode), 16)
                            self._unicode = None
                            if 0xD800 <= code <= 0xDBFF:
                                self._high_surrogate = code
                            elif 0xDC00 <= code <= 0xDFFF and self._high_surrogate is not None:
                                combined = 0x10000 + ((self._high_surrogate - 0xD800) << 10) + (code - 0xDC00)
                                self._high_surrogate = None
                                self._push_char(chr(combined), target)
                            elif not (0xDC00 <= code <= 0xDFFF):
                                self._high_surrogate = None
                                self._push_char(chr(code), target)
                    else:
                        self._unicode = None
                    continue
                if self._escape:
                    self._escape = False
                    if ch == 'u':
                        self._unicode = []
                    elif ch in _JSON_ESCAPES:
                        self._high_surrogate = None
                        self._push_char(_JSON_ESCAPES[ch], target)
                    continue
                if ch == '\\':
                    self._escape = True
                    continue
                self._high_surrogate = None
                if ch == '"':
                    self._in_string = False
                    if self._expect_key and self._expect_key[-1]:
                        self._keys[-1] = ''.join(self._str_buf)
                        self._str_buf.clear()
                        self._expect_key[-1] = False
                        if len(self._stack) == 1:
                            self._in_cases = self._keys[-1] == 'cases'
                    elif target is not None:
                        piece = ''.join(self._str_buf)
                        self._str_buf.clear()
                        if target == 'case_label':
                            label = piece.strip()
                            if label:
                                prefix = '\n\n' if self._emitted_any else ''
                                self._emit_clean(prefix + '**' + label + '**\n', flush=True)
                        else:
                            self._emit_clean(piece, flush=True)
                    else:
                        self._str_buf.clear()
                    continue
                self._push_char(ch, target)
                # Flush streaming answer prose incrementally without waiting for closing quote
                if target in ('answer', 'clarification', 'case_answer') and self._str_buf:
                    piece = ''.join(self._str_buf)
                    self._str_buf.clear()
                    self._emit_clean(piece, flush=False)
                continue

            if ch in ' \t\r\n':
                continue
            if ch == '"':
                self._in_string = True
                self._str_buf.clear()
                if self._active_target() == 'case_answer' and self._emitted_any and not self._text_buf:
                    pass
                continue
            if ch == '{':
                self._stack.append('{')
                self._expect_key.append(True)
                self._keys.append(None)
                if self._in_cases and len(self._stack) == 3:
                    self._case_index += 1
            elif ch == '[':
                self._stack.append('[')
            elif ch == '}':
                if self._stack and self._stack[-1] == '{':
                    self._stack.pop()
                    self._expect_key.pop()
                    self._keys.pop()
            elif ch == ']':
                if self._stack and self._stack[-1] == '[':
                    self._stack.pop()
                    if len(self._stack) == 1:
                        self._in_cases = False
            elif ch == ',':
                if self._stack and self._stack[-1] == '{':
                    self._expect_key[-1] = True
                    self._keys[-1] = None

    def finish(self):
        self._emit_clean('', flush=True)


async def astream_llm(llm, messages, *, on_text=None, fallback_sync=False):
    """Stream chat completion tokens when an AsyncOpenAI client is present; fall back safely otherwise."""
    aclient = getattr(llm, 'aclient', None)
    completions = getattr(getattr(aclient, 'chat', None), 'completions', None)
    create = getattr(completions, 'create', None)
    use_stream = callable(create) and not getattr(llm, '_disable_stream', False) and (
        not fallback_sync or getattr(llm, '_stream_enabled', False)
    )
    if not use_stream:
        if fallback_sync:
            return await asyncio.to_thread(llm, messages=messages)
        if callable(getattr(llm, 'acall', None)):
            return await llm.acall(messages=messages)
        return await asyncio.to_thread(llm, messages=messages)

    from openai import NOT_GIVEN
    from kag.interface.common.llm_client import LLMClient
    from kag.http_api.provider_budget import BudgetError

    expected_model = getattr(llm, '_expected_response_model', None)
    started = perf_counter()
    first_token = False
    params = dict(
        model=llm.model,
        messages=messages,
        stream=True,
        temperature=getattr(llm, 'temperature', 0.7),
        timeout=getattr(llm, 'timeout', None),
        max_tokens=llm.max_tokens if getattr(llm, 'max_tokens', 0) > 0 else NOT_GIVEN,
        stop=getattr(llm, 'stop', NOT_GIVEN),
        seed=getattr(llm, 'seed', NOT_GIVEN),
        top_p=getattr(llm, 'top_p', NOT_GIVEN),
    )
    extra_body = getattr(llm, 'extra_body', None)
    if extra_body:
        params['extra_body'] = extra_body

    stream = await create(**params)
    parts = []
    observed_model = None
    finish_reason = None
    usage = None
    try:
        async for chunk in stream:
            chunk_model = getattr(chunk, 'model', None)
            if chunk_model and observed_model is None:
                observed_model = chunk_model
                if expected_model and observed_model != expected_model:
                    raise BudgetError('PROVIDER_RESPONSE_MODEL_MISMATCH')
            if getattr(chunk, 'usage', None) is not None:
                usage = chunk.usage
            choices = getattr(chunk, 'choices', None)
            if not choices:
                continue
            choice = choices[0]
            if getattr(choice, 'finish_reason', None):
                finish_reason = choice.finish_reason
            delta = getattr(getattr(choice, 'delta', None), 'content', None)
            if delta:
                if not first_token:
                    first_token = True
                    legal_trace('model.ttft', ttft_ms=round((perf_counter() - started) * 1000, 3))
                parts.append(delta)
                if on_text is not None:
                    on_text(delta)
    finally:
        close = getattr(stream, 'close', None)
        if callable(close):
            closed = close()
            if asyncio.iscoroutine(closed):
                await closed

    token_meter = LLMClient.get_token_meter()
    if token_meter and usage is not None:
        try:
            token_meter.update(usage.completion_tokens, usage.prompt_tokens, usage.total_tokens)
        except Exception:
            pass
    full = ''.join(parts)
    legal_trace('model.output', content=full, finish_reason=finish_reason, model=observed_model)
    return full


def sanction_free_query(question):
    return ' '.join(_SEARCH_SANCTION.sub('', normalize('NFC', question)).split())


def legal_trace(stage, **data):
    sink = _LEGAL_TRACE.get()
    if sink is not None:
        sink(stage, data)


@contextmanager
def legal_timing(stage):
    started, outcome = perf_counter(), 'error'
    try:
        yield
        outcome = 'ok'
    finally:
        legal_trace(stage, duration_ms=round((perf_counter()-started)*1000, 3), outcome=outcome)

class CandidateError(ValueError):
    """Invalid model output, distinct from a model transport error."""


_DOCUMENT = re.compile(r'\b\d+/(?:\d{4}/[\wĐđ-]+|VBHN-[\wĐđ-]+)', re.UNICODE | re.I)
DOCUMENT_CONTENT_PREFIX = 'Trích nội dung văn bản: '


def document_number_matches(metadata, number):
    return any((metadata.get(field) or '').casefold() == number.casefold()
               for field in ('so_hieu', 'official_so_hieu'))


def qcvn_matches(query, qcvn):
    """An explicit QCVN year must match even when its authority is omitted."""
    actual = re.sub(r'\s+', '', str(qcvn or '')).casefold()
    for version, authority in re.findall(r'\b(QCVN\s*\d+\s*:\s*\d{4})(?:\s*/\s*([\w-]+))?', query, re.I):
        expected = re.sub(r'\s+', '', version).casefold()
        if actual.split('/')[0] != expected or authority and actual != expected+'/'+authority.casefold():
            return False
    return True


def document_title_question(query):
    """Only an explicit document-name lookup; mixed legal questions stay factual."""
    if not isinstance(query, str):
        return None
    question = query.removeprefix(DOCUMENT_CONTENT_PREFIX).strip()
    numbers = set(_DOCUMENT.findall(question))
    if len(numbers) != 1:
        return None
    number = next(iter(numbers))
    document = r'(?:văn bản(?: hợp nhất)?|nghị định|thông tư|luật|nghị quyết|quyết định)(?: số)?\s+'+re.escape(number.casefold())
    pattern = (r'(?:tên(?: đầy đủ)?(?: của)?\s+'+document+r'(?:\s+là gì)?|'
               +document+r'\s+(?:có )?tên(?: gọi)? là gì)\s*[?.]?')
    return number if re.fullmatch(pattern, question.casefold()) else None


def exact_source_question(query):
    """Only a document name or an explicit, single-coordinate quotation."""
    if document_title_question(query):
        return True
    if not isinstance(query,str):
        return False
    question=query.strip()
    if question.startswith(DOCUMENT_CONTENT_PREFIX):
        question=question[len(DOCUMENT_CONTENT_PREFIX):].strip()
    elif question.casefold().startswith('trích nguyên văn '):
        question=question[len('trích nguyên văn '):].strip()
    else:
        return False
    numbers=set(_DOCUMENT.findall(question))
    if len(numbers)!=1:
        return False
    article=r'điều\s+\d+[a-zđ]?'
    clause=r'khoản\s+\d+[a-zđ]?'
    point=r'điểm\s+[a-zđ]'
    unit=r'(?:'+point+r'\s+'+clause+r'\s+'+article+r'|'+clause+r'\s+'+article+r'|'+article+r')'
    document=r'(?:văn bản(?: hợp nhất)?|nghị định|thông tư|luật|nghị quyết|quyết định)(?: số)?\s+'
    return bool(re.fullmatch(unit+r'\s+(?:(?:của|thuộc)\s+)?'+document+
                            re.escape(next(iter(numbers)).casefold())+r'\s*[?.]?',question.casefold()))


_NUMBER = re.compile(r'(?<!\w)[+−-]?\d+(?:[.,/:–-]\d+)*(?:\s*%)?', re.UNICODE)
_IDENTIFIER = re.compile(r'\b(?=[\w:/@.-]*[^\W\d_])\w+(?:(?:::|[_:@./-])\w+)+\b')
# _REFERENCE = re.compile(r'\b(?:Điều\s+\d+[a-zđ]?|khoản\s+\d+[a-zđ]?|điểm\s+[a-zđ])\b', re.I)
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


_SCOPE = re.compile(r'\b(?:xe mô tô|xe gắn máy|ô tô|xe ô tô|xe đạp điện|xe đạp|'
                    r'xe máy điện|xe máy chuyên dùng|xe máy|xe số|xe tay ga|xe tải|xe khách|người đi bộ|người điều khiển|'
                    r'người lái xe|chủ xe|cá nhân|tổ chức(?!\s+giao thông\b)|doanh nghiệp|trẻ em|'
                    r'người chưa thành niên|người thành niên)\b', re.I)
_NEGATION = re.compile(r'\b(?:không\s+(?:được\s+phép|chấp\s+hành|[^\W\d_]+)|'
                       r'chưa\s+(?:đủ|có|được)|không|chưa|cấm)\b', re.I)
def material_constraints(text):
    """Return literal legal anchors; matching never changes the source."""
    return {
        'documents': set(_DOCUMENT.findall(text)),
        'identities': set(_IDENTIFIER.findall(text)),
        'numbers': set(_NUMBER.findall(text)),
        # 'references': set(_REFERENCE.findall(text)),
        'references': {_reference_text(match) for match in _REFERENCE.finditer(text)},
        'scope': {v.casefold() for v in _SCOPE.findall(text)},
        'negation': {v.casefold() for v in _NEGATION.findall(text)},
    }


def _clauses(text):
    return [part for part in re.split(
        r'(?<!\d)[;.!?\n](?!\d)|\b(?:và|hoặc)\s+(?=Điều\b|xe\b|ô tô\b|'
        r'người\b|cá nhân\b|tổ chức\b|doanh nghiệp\b|công ty\b|ông\b|bà\b|anh\b|chị\b)',
        text, flags=re.I) if part.strip()]


def _reference_bindings(text):
    bindings = set()
    documents = _DOCUMENT.findall(text)
    current_document = documents[0] if len(set(documents)) == 1 else None
    for part in _clauses(text):
        references = list(_REFERENCE.finditer(part))
        docs = list(_DOCUMENT.finditer(part))
        # articles = [match for match in references if match.group().casefold().startswith('điều')]
        articles = [match for match in references if _reference_text(match).casefold().startswith('điều')]
        owners = {}
        prefix = docs and articles and docs[0].start() < articles[0].start()
        for index, match in enumerate(articles):
            end = articles[index+1].start() if index+1 < len(articles) else len(part)
            candidates = ([doc for doc in docs if doc.start() < match.start()] if prefix
                          else [doc for doc in docs if match.end() <= doc.start() < end])
            owners[match.start()] = (candidates[-1 if prefix else 0].group() if candidates
                                    else current_document)
        article = clause = None
        article_document = current_document
        for index, match in enumerate(references):
            # reference = match.group().casefold()
            reference = _reference_text(match).casefold()
            if reference.startswith('điều'):
                article, clause = reference, None
                article_document = owners[match.start()]
                bindings.add((article_document, article, None, None))
            else:
                # future = next((m for m in references[index+1:] if m.group().casefold().startswith('điều')), None)
                future = next((m for m in references[index+1:] if _reference_text(m).casefold().startswith('điều')), None)
                # owner = article or (future.group().casefold() if future else None)
                owner = article or (_reference_text(future).casefold() if future else None)
                doc = article_document if article else owners[future.start()] if future else docs[0].group() if len(docs)==1 else current_document
                if reference.startswith('khoản'):
                    clause = reference
                    bindings.add((doc, owner, clause, None))
                else:
                    # parent = clause or next((m.group().casefold() for m in references[index+1:]
                    #                         if m.group().casefold().startswith('khoản')), None)
                    following = (_reference_text(m).casefold() for m in references[index+1:])
                    parent = clause or next((value for value in following if value.startswith('khoản')), None)
                    bindings.add((doc, owner, parent, reference))
        if docs:
            current_document = docs[-1].group()
    return bindings
