import { api, apiResponse, send, ApiError, type ContentRecord } from "../../api.ts";

type Citation = {
  doc_id: string;
  unit_id: string | null;
  sign_id?: string | null;
  quote: string;
  source?: {
    contract_version: string;
    release_id: string;
    source_snapshot_id: string;
    entity_type: string;
    entity_id: string;
    text: string;
    metadata: Record<string, unknown>;
    document_metadata: Record<string, unknown>;
  };
};
export type ChatProgress = {
  schemaVersion: 1;
  requestId: string;
  messageId: string;
  sequence: number;
  stepId: string;
  stage: string;
  status: "running" | "completed" | "failed" | "cancelled";
  title: string;
  detail: string;
  sources?: string[];
};
function validProgress(value: unknown, id: string): value is ChatProgress {
  if (!value || typeof value !== "object") return false;
  const step = value as ChatProgress;
  return step.schemaVersion === 1 && step.messageId === id && step.requestId === id &&
    Number.isSafeInteger(step.sequence) && step.sequence > 0 &&
    typeof step.stepId === "string" && !!step.stepId && typeof step.stage === "string" &&
    ["running", "completed", "failed", "cancelled"].includes(step.status) &&
    typeof step.title === "string" && !!step.title.trim() && typeof step.detail === "string" &&
    (step.sources === undefined || (Array.isArray(step.sources) && step.sources.every(s => typeof s === "string")));
}
export type AnswerVerificationStatus = "direct" | "pending" | "unverified" | "verified";
export type StreamingAnswer = {
  messageId: string;
  requestId: string;
  content: string;
  sequence: number;
  verificationStatus: AnswerVerificationStatus;
  active: boolean;
};
type AnswerStartEvent = {
  schemaVersion: 1;
  requestId: string;
  messageId: string;
  sequence: number;
  verificationStatus: "direct" | "pending" | "unverified";
};
type AnswerDeltaEvent = {
  schemaVersion: 1;
  requestId: string;
  messageId: string;
  sequence: number;
  delta: string;
};
type AnswerReplaceEvent = {
  schemaVersion: 1;
  requestId: string;
  messageId: string;
  sequence: number;
  content: string;
  verificationStatus?: AnswerVerificationStatus;
};
function validAnswerBase(value: unknown, id: string): value is { schemaVersion: 1; requestId: string; messageId: string; sequence: number } {
  if (!value || typeof value !== "object") return false;
  const ev = value as AnswerStartEvent;
  return ev.schemaVersion === 1 && ev.messageId === id && ev.requestId === id &&
    Number.isSafeInteger(ev.sequence) && ev.sequence > 0;
}
function validAnswerStart(value: unknown, id: string): value is AnswerStartEvent {
  if (!validAnswerBase(value, id)) return false;
  const status = (value as AnswerStartEvent).verificationStatus;
  return status === "direct" || status === "pending" || status === "unverified";
}
function validAnswerDelta(value: unknown, id: string): value is AnswerDeltaEvent {
  if (!validAnswerBase(value, id)) return false;
  const delta = (value as AnswerDeltaEvent).delta;
  return typeof delta === "string" && delta.length > 0;
}
function validAnswerReplace(value: unknown, id: string): value is AnswerReplaceEvent {
  if (!validAnswerBase(value, id)) return false;
  const ev = value as AnswerReplaceEvent;
  return typeof ev.content === "string" &&
    (ev.verificationStatus === undefined || ["direct", "pending", "unverified", "verified"].includes(ev.verificationStatus));
}
type ChatRecord = {
  id: string;
  conversationId?: string;
  conversationTitle?: string;
  mode?: string;
  reason?: string;
  question: string;
  understoodQuestion?: string;
  answer: string;
  state: string;
  citations: Citation[];
  progress?: ChatProgress[];
};
function withProgress(row: ChatRecord, previous?: ChatProgress[]): ChatRecord {
  if (row.progress === undefined) return previous?.length ? { ...row, progress: previous } : row;
  const progress = Array.isArray(row.progress) ? row.progress.filter(step => validProgress(step, row.id)) : [];
  return { ...row, progress };
}
type ChatState = {
  rows: ChatRecord[];
  streaming: Record<string, StreamingAnswer>;
  loading: boolean;
  loadingMore: boolean;
  nextCursor: string;
  moreError: string;
  error: string;
  busy: boolean;
  stopping: boolean;
  currentId?: string;
  currentTurnId?: string;
  requestError: string;
  observed:
    | "idle"
    | "answered"
    | "clarify"
    | "abstained"
    | "unavailable"
    | "offline"
    | "error"
    | "cancelled";
};
const unavailableMessage =
  "Trợ lý chưa xử lý xong câu hỏi. Bạn có thể thử lại hoặc hỏi cụ thể hơn.";

function record(value: unknown): value is ChatRecord {
  if (!value || typeof value !== "object") return false;
  const row = value as ChatRecord;
  return (
    typeof row.id === "string" &&
    !!row.id &&
    (row.conversationId === undefined ||
      (typeof row.conversationId === "string" && !!row.conversationId)) &&
    (row.conversationTitle === undefined || typeof row.conversationTitle === "string") &&
    typeof row.question === "string" &&
    (row.understoodQuestion === undefined || typeof row.understoodQuestion === "string") &&
    typeof row.answer === "string" &&
    typeof row.state === "string" &&
    Array.isArray(row.citations)
  );
}

export function chatStateLabel(state: string) {
  const labels: Record<string, string> = {
    ANSWERED: "Đã trả lời",
    PROCESSING: "Đang trả lời",
    CANCELLED: "Đã dừng trả lời",
    CLARIFY: "Cần làm rõ câu hỏi",
    KAG_ABSTAINED: "Không có căn cứ",
    UNAVAILABLE: "Dịch vụ chưa khả dụng",
  };
  return labels[state] ?? "Chưa xác định";
}

const chatModelIssues: Record<string, string> = {
  CHAT_MODEL_REQUIRED: "Chưa cấu hình model trả lời. Nhờ quản trị viên lưu model và khóa API.",
  CHAT_BLOCKED: "Địa chỉ model trả lời bị chặn. Nhờ quản trị viên kiểm tra địa chỉ và quyền kết nối.",
  CHAT_PROXY_POLICY_UNVERIFIED: "Proxy của model trả lời chưa có giới hạn lượt gọi phù hợp. Nhờ quản trị viên kiểm tra cấu hình.",
  CHAT_AUTH_FAILED: "Nhà cung cấp model trả lời từ chối khóa API. Nhờ quản trị viên kiểm tra khóa.",
  CHAT_MODEL_NOT_FOUND: "Nhà cung cấp không tìm thấy model trả lời. Nhờ quản trị viên kiểm tra tên model.",
  CHAT_RATE_LIMITED: "Nhà cung cấp model trả lời giới hạn lượt gọi. Chờ rồi thử lại.",
  CHAT_PROVIDER_ERROR: "Dịch vụ model trả lời gặp lỗi. Kiểm tra nhà cung cấp rồi thử lại.",
  CHAT_NETWORK_ERROR: "Không kết nối được dịch vụ model trả lời. Kiểm tra địa chỉ hoặc proxy rồi thử lại.",
  CHAT_TIMEOUT: "Dịch vụ model trả lời không phản hồi kịp. Kiểm tra kết nối rồi thử lại.",
  EMBEDDING_PROVIDER_ERROR: "Dịch vụ Embedding gặp lỗi khi tìm nguồn. Kiểm tra nhà cung cấp rồi thử lại.",
  EMBEDDING_BLOCKED: "Địa chỉ Embedding bị chặn. Nhờ quản trị viên kiểm tra quyền kết nối.",
  EMBEDDING_PROXY_UNVERIFIED: "Proxy Embedding chưa có giới hạn lượt gọi phù hợp. Nhờ quản trị viên kiểm tra cấu hình.",
};

export function chatView(row: ChatRecord) {
  const empty = { answer: "", citations: [] as Citation[] };
  if (row.state === "CLARIFY")
    return {
      status: "Cần làm rõ câu hỏi",
      ...empty,
      answer: row.answer.trim().length <= 500 ? row.answer : "",
    };
  if (row.state === "KAG_ABSTAINED")
    return {
      status:
        row.reason === "out_of_scope"
          ? "Trợ lý chỉ hỗ trợ luật giao thông đường bộ Việt Nam."
          : row.reason === "no_source"
            ? "Dữ liệu hiện chưa có nguồn đã xác minh cho câu hỏi này."
            : row.reason === "expired"
              ? "Văn bản được hỏi đã hết hiệu lực trong phạm vi giao thông đường bộ."
              : "Hiện tôi chưa tìm được đủ căn cứ pháp lý được xác minh để trả lời chính xác câu hỏi này.",
      ...empty,
    };
  if (row.state === "UNAVAILABLE") return { status: chatModelIssues[row.reason ?? ""] ?? unavailableMessage, ...empty };
  if (row.state === "CANCELLED") return { status: "Đã dừng trả lời", ...empty };
  if (row.state === "PROCESSING") return { status: "Đang trả lời…", ...empty };
  if (
    row.state === "ANSWERED" &&
    row.mode === "reply" &&
    !row.citations.length &&
    row.answer.trim() &&
    row.answer.length <= 500
  )
    return { status: "Đã trả lời", ...empty, answer: row.answer };
  const citationsValid =
    row.citations.length > 0 &&
    row.citations.length <= 20 &&
    row.citations.every(
      (c) =>
        c &&
        typeof c.doc_id === "string" &&
        !!c.doc_id.trim() &&
        typeof c.quote === "string" &&
        !!c.quote.trim() &&
        (c.source ? snapshotMatches(c) : typeof c.unit_id === "string" && !!c.unit_id.trim()),
    );
  if (row.state !== "ANSWERED" || !row.answer.trim() || !citationsValid)
    return { status: "Chưa có câu trả lời đủ căn cứ.", ...empty };
  return {
    status: "Đã trả lời",
    answer: row.answer,
    citations: row.citations,
  };
}

export function citationAnswerPrefix(answer: string, citations: Pick<Citation, "quote">[]) {
  if (!citations.length) return undefined;
  // KAG appends the verified quotes in citation order, separated by blank lines.
  const quotedBody = citations.map((citation) => citation.quote).join("\n\n");
  if (!answer.endsWith(quotedBody)) return undefined;
  const prefix = answer.slice(0, answer.length - quotedBody.length);
  return !prefix || prefix.endsWith("\n") ? prefix : undefined;
}

function originalDocumentUrl(docId: string, value: unknown) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value.trim())) return;
  try {
    const url = new URL(value);
    if (url.username || url.password) return;
    // Older citations saved the Công báo page for the 2012 document with the same number.
    if (docId === "11_VBHN_VPQH" && url.href === "https://congbao.chinhphu.vn/van-ban/x-17539.htm")
      return "https://congbao.chinhphu.vn/van-ban/van-ban-hop-nhat-so-11-vbhn-vpqh-44425.htm";
    return url.href;
  } catch {
    return undefined;
  }
}

export function citationOriginalUrl(citation: Citation) {
  if (!citation.source || !snapshotMatches(citation)) return;
  return originalDocumentUrl(citation.doc_id, citation.source.document_metadata.source_url);
}

export async function loadCitationSource(citation: Citation) {
  if (citation.source) {
    if (!snapshotMatches(citation)) throw new ApiError("Bản chụp nguồn không khớp", 502);
    const { metadata, document_metadata: doc, entity_type: kind } = citation.source;
    let unitType = kind.endsWith(".LegalUnit")
      ? String(metadata.unit_type ?? "Đơn vị pháp lý")
      : "Văn bản";
    if (kind.endsWith(".TrafficSign")) {
      const labels: Record<string, string> = {
        family: "Nhóm biển báo",
        variant: "Biến thể biển báo",
        standalone: "Biển báo",
      };
      unitType = labels[String(metadata.record_type)] ?? "Biển báo";
      if (
        metadata.record_type === "variant" &&
        ["family_shared", "contextual"].includes(String(metadata.description_scope))
      )
        unitType += ", quy định chung";
      if (typeof metadata.qcvn === "string" && metadata.qcvn) unitType += ` (${metadata.qcvn})`;
    }
    return {
      title: String(doc.title ?? citation.doc_id),
      number: String(
        (typeof doc.official_so_hieu === "string" && doc.official_so_hieu.trim()) ||
          doc.so_hieu ||
          citation.doc_id,
      ),
      unitType,
      text: citation.source.text,
    };
  }
  const [documents, units] = await Promise.all([
    api<ContentRecord[]>("/documents"),
    api<ContentRecord[]>(`/units?docId=${encodeURIComponent(citation.doc_id)}`),
  ]);
  if (!Array.isArray(documents) || !Array.isArray(units)) throw new ApiError("Nguồn không hợp lệ", 502);
  const doc = documents.find((d) => d.externalId === citation.doc_id),
    unit = units.find((u) => u.externalId === citation.unit_id);
  if (
    !doc?.data ||
    !unit?.data ||
    unit.data.doc_id !== citation.doc_id ||
    typeof unit.data.text !== "string" ||
    !citation.quote.trim() ||
    !unit.data.text.includes(citation.quote) ||
    typeof doc.data.title !== "string" ||
    typeof doc.data.so_hieu !== "string" ||
    typeof unit.data.unit_type !== "string"
  )
    throw new ApiError("Nguồn chưa khả dụng", 502);
  const originalUrl = originalDocumentUrl(citation.doc_id, doc.data.source);
  return {
    title: doc.data.title,
    number:
      (typeof doc.data.official_so_hieu === "string" && doc.data.official_so_hieu.trim()) ||
      doc.data.so_hieu,
    unitType: unit.data.unit_type,
    text: unit.data.text,
    ...(originalUrl ? { originalUrl } : {}),
  };
}

export async function loadCitationDocument(citation: Citation, references: Citation[], signal?: AbortSignal) {
  const response = await apiResponse(`/documents/${encodeURIComponent(citation.doc_id)}/text`, { signal });
  if (!response.ok || !response.headers.get("Content-Type")?.startsWith("text/plain")) return;
  const text = (await response.text()).replace(/\r\n?/g, "\n");
  const quote = citation.quote.replace(/\r\n?/g, "\n");
  if (!quote.trim()) return;

  const first = text.indexOf(quote);
  if (first < 0) return;
  if (text.indexOf(quote, first + 1) < 0) return { text, start: first, end: first + quote.length };

  // A repeated quote can be located by its cited parent from the same source snapshot.
  const parentId = citation.source?.metadata.parent_id;
  if (typeof parentId !== "string" || !parentId) return;
  const parent = references.find((reference) =>
    reference.doc_id === citation.doc_id && reference.unit_id === parentId &&
    reference.source?.source_snapshot_id === citation.source?.source_snapshot_id &&
    snapshotMatches(reference),
  );
  if (!parent) return;

  const context = parent.quote.replace(/\r\n?/g, "\n");
  const contextStart = text.indexOf(context);
  const offset = context.indexOf(quote);
  if (contextStart < 0 || offset < 0 || text.indexOf(context, contextStart + 1) >= 0 ||
    context.indexOf(quote, offset + 1) >= 0) return;
  const start = contextStart + offset;
  return { text, start, end: start + quote.length };
}

function snapshotMatches(citation: Citation) {
  const source = citation.source;
  if (
    !source ||
    source.contract_version !== "graph-source-v1" ||
    typeof source.release_id !== "string" ||
    !source.release_id ||
    typeof source.source_snapshot_id !== "string" ||
    !source.source_snapshot_id ||
    typeof source.entity_type !== "string" ||
    typeof source.entity_id !== "string" ||
    source.text !== citation.quote ||
    !source.metadata ||
    !source.document_metadata ||
    source.document_metadata.id !== citation.doc_id ||
    source.metadata.id !== source.entity_id
  )
    return false;
  return source.entity_type.endsWith(".LegalDocument")
    ? source.entity_id === citation.doc_id
    : source.entity_type.endsWith(".LegalUnit")
      ? source.entity_id === citation.unit_id && source.metadata.doc_id === citation.doc_id
      : source.entity_type.endsWith(".TrafficSign") &&
        source.entity_id === citation.sign_id &&
        source.metadata.doc_id === citation.doc_id;
}

export function createChat() {
  let state: ChatState = {
    rows: [],
    streaming: {},
    loading: true,
    loadingMore: false,
    nextCursor: "",
    moreError: "",
    error: "",
    busy: false,
    stopping: false,
    requestError: "",
    observed: "idle",
  };
  const listeners = new Set<() => void>();
  let history: Promise<void> | undefined;
  type Pending = {
    controller: AbortController;
    id?: string;
    stopRequested: boolean;
    stopTask?: Promise<void>;
    terminal?: ChatRecord;
    disposed: boolean;
    lastAnswerSeq: number;
    bufferedDelta: string;
    bufferedSeq: number;
    rafId?: number;
  };
  let current: Pending | undefined;
  function update(change: Partial<ChatState>) {
    state = { ...state, ...change };
    listeners.forEach((listener) => listener());
  }
  function cancelScheduledFlush(operation: Pending) {
    if (operation.rafId !== undefined && typeof globalThis.cancelAnimationFrame === "function") {
      globalThis.cancelAnimationFrame(operation.rafId);
    }
    operation.rafId = undefined;
  }
  function flushDelta(operation: Pending) {
    cancelScheduledFlush(operation);
    if (
      !operation.bufferedDelta ||
      current !== operation ||
      operation.stopRequested ||
      operation.terminal ||
      !operation.id
    ) {
      operation.bufferedDelta = "";
      return;
    }
    const id = operation.id;
    const active = state.rows.find((item) => item.id === id);
    if (!active || active.state !== "PROCESSING") {
      operation.bufferedDelta = "";
      return;
    }
    const prev = state.streaming[id];
    const next: StreamingAnswer = {
      messageId: id,
      requestId: id,
      content: (prev?.content ?? "") + operation.bufferedDelta,
      sequence: operation.bufferedSeq,
      verificationStatus: prev?.verificationStatus ?? "pending",
      active: true,
    };
    operation.bufferedDelta = "";
    update({ streaming: { ...state.streaming, [id]: next } });
  }
  function scheduleDeltaFlush(operation: Pending) {
    if (typeof globalThis.requestAnimationFrame === "function") {
      if (operation.rafId === undefined) {
        operation.rafId = globalThis.requestAnimationFrame(() => flushDelta(operation));
      }
    } else {
      flushDelta(operation);
    }
  }
  function settleStreaming(id: string, terminalState: string): Record<string, StreamingAnswer> {
    const prev = state.streaming[id];
    if (!prev) return state.streaming;
    if (terminalState === "CANCELLED" && prev.verificationStatus === "direct" && prev.content.trim()) {
      return { ...state.streaming, [id]: { ...prev, active: false } };
    }
    const next = { ...state.streaming };
    delete next[id];
    return next;
  }
  function receive(row: ChatRecord, operation: Pending) {
    if (current !== operation) return;
    if (row.state !== "PROCESSING") {
      cancelScheduledFlush(operation);
      operation.bufferedDelta = "";
    }
    row = withProgress(row, state.rows.find(old => old.id === row.id)?.progress);
    const view = chatView(row);
    if (row.state === "ANSWERED" && !view.answer) throw new ApiError("Phản hồi trợ lý không hợp lệ", 502);
    update({
      rows: [row, ...state.rows.filter((old) => old.id !== row.id)],
      currentId: row.conversationId ?? row.id,
      currentTurnId: row.id,
      ...(row.state === "PROCESSING"
        ? {}
        : {
            streaming: settleStreaming(row.id, row.state),
            observed:
              row.state === "CLARIFY"
                ? "clarify"
                : view.answer
                  ? "answered"
                  : row.state === "KAG_ABSTAINED"
                    ? "abstained"
                    : row.state === "CANCELLED"
                      ? "cancelled"
                      : "unavailable",
            requestError: row.state === "UNAVAILABLE" ? view.status : "",
          }),
    });
  }
  async function stop(operation: Pending) {
    if (current !== operation || !operation.id || operation.stopTask) return operation.stopTask;
    operation.stopTask = (async () => {
      try {
        const row = await api<unknown>(`/chat/${operation.id}/stop`, {
          ...send("POST"),
          signal: operation.controller.signal,
        });
        if (current !== operation || operation.terminal) return;
        if (
          !record(row) ||
          row.id !== operation.id ||
          !["CANCELLED", "ANSWERED", "CLARIFY", "KAG_ABSTAINED", "UNAVAILABLE"].includes(row.state)
        )
          throw new ApiError("Chưa xác nhận dừng trả lời", 502);
        receive(row, operation);
        operation.terminal = row;
        operation.controller.abort();
      } catch {
        operation.stopRequested = false;
        if (current === operation && !operation.terminal)
          update({
            stopping: false,
            requestError: "Chưa xác nhận được việc dừng. Kiểm tra kết nối và tải lại lịch sử.",
          });
        operation.stopTask = undefined;
      }
    })();
    return operation.stopTask;
  }
  function loadHistory(more: boolean, selected?: string): Promise<void> {
    if (history) return history;
    if (more && (!state.nextCursor || state.busy)) return Promise.resolve();
    update(
      more ? { loadingMore: true, moreError: "" } : { loading: true, error: "", moreError: "" },
    );
    let nextCursor = "";
    const path = more
      ? `/chat?before=${encodeURIComponent(state.nextCursor)}`
      : selected
        ? `/chat?selected=${encodeURIComponent(selected)}`
        : "/chat";
    history = apiResponse(path)
      .then(async (response) => {
        if (!response.ok) throw new ApiError("Lịch sử chưa khả dụng", response.status);
        nextCursor = response.headers.get("X-Next-Cursor") ?? "";
        return response.json();
      })
      .then((rows) => {
        if (!Array.isArray(rows) || !rows.every(record)) throw new ApiError("Lịch sử không hợp lệ", 502);
        const known = new Set(state.rows.map((row) => row.id));
        const records = rows.map(row => withProgress(row));
        update({
          rows: more ? [...state.rows, ...records.filter(row => !known.has(row.id))] : records,
          ...(more ? {} : { streaming: {} }),
          nextCursor,
        });
      })
      .catch((error) => {
        const status = error instanceof ApiError ? error.status : -1;
        update({
          [more ? "moreError" : "error"]:
            status === 0
              ? "Không kết nối được máy chủ. Hãy thử lại."
              : status === 401
                ? "Phiên đã hết hạn. Vui lòng đăng nhập lại."
                : "Không tải được lịch sử. Hãy thử lại.",
          ...(status === 401 ? { rows: [], nextCursor: "" } : {}),
        });
      })
      .finally(() => {
        history = undefined;
        update({ loading: false, loadingMore: false });
      });
    return history;
  }
  function load(selected?: string) {
    return loadHistory(false, selected);
  }
  async function submit(message: string, conversationId?: string, onStarted?: (id: string) => void) {
    if (state.busy || state.loading || state.loadingMore || !message.trim() || message.length > 4000)
      return false;
    update({
      busy: true,
      stopping: false,
      currentId: conversationId,
      currentTurnId: undefined,
      observed: "idle",
      requestError: "",
    });
    const operation: Pending = {
      controller: new AbortController(),
      stopRequested: false,
      disposed: false,
      lastAnswerSeq: 0,
      bufferedDelta: "",
      bufferedSeq: 0,
    };
    current = operation;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await apiResponse("/chat/stream?progress=true", {
        ...send("POST", { message, conversationId }),
        signal: operation.controller.signal,
      });
      if (!response.ok) throw new ApiError("Trợ lý chưa khả dụng", response.status);
      if (
        !response.headers.get("Content-Type")?.toLowerCase().startsWith("text/event-stream") ||
        !response.body
      )
        throw new ApiError("Phản hồi trợ lý không hợp lệ", 502);
      reader = response.body.getReader();
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let buffer = "",
        event = "",
        payload = "",
        bytes = 0;
      while (current === operation) {
        let chunk: ReadableStreamReadResult<Uint8Array>;
        try {
          chunk = await reader.read();
        } catch {
          throw new ApiError("Mất kết nối với trợ lý", 0);
        }
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 2 * 1024 * 1024) throw new ApiError("Phản hồi trợ lý vượt giới hạn dung lượng", 502);
        try {
          buffer += decoder.decode(chunk.value, { stream: true });
        } catch {
          throw new ApiError("Mã hóa phản hồi trợ lý không hợp lệ", 502);
        }
        let end: number;
        while ((end = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, end).replace(/\r$/, "");
          buffer = buffer.slice(end + 1);
          if (line.startsWith(":")) continue;
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) payload += line.slice(5).trimStart();
          else if (line === "" && payload) {
            let row: unknown;
            try {
              row = JSON.parse(payload);
            } catch {
              throw new ApiError("Dữ liệu phản hồi trợ lý không hợp lệ", 502);
            }
            if (event === "progress") {
              const active = state.rows.find(item => item.id === operation.id);
              if (current === operation && !operation.stopRequested && !operation.terminal &&
                  active?.state === "PROCESSING" && validProgress(row, active.id)) {
                const steps = [...(active.progress ?? [])];
                if (steps.every(step => step.sequence < row.sequence)) {
                  const index = steps.findIndex(step => step.stepId === row.stepId);
                  if (index < 0) steps.push(row);
                  else steps[index] = row;
                  update({ rows: state.rows.map(item => item === active ? { ...item, progress: steps } : item) });
                }
              }
              event = "";
              payload = "";
              continue;
            }
            if (event === "answer_start" || event === "answer_delta" || event === "answer_replace") {
              const active = state.rows.find(item => item.id === operation.id);
              if (current === operation && !operation.stopRequested && !operation.terminal &&
                  active?.state === "PROCESSING") {
                if (event === "answer_start" && validAnswerStart(row, active.id) && row.sequence > operation.lastAnswerSeq) {
                  cancelScheduledFlush(operation);
                  operation.bufferedDelta = "";
                  operation.lastAnswerSeq = row.sequence;
                  update({
                    streaming: {
                      ...state.streaming,
                      [active.id]: {
                        messageId: active.id,
                        requestId: active.id,
                        content: "",
                        sequence: row.sequence,
                        verificationStatus: row.verificationStatus,
                        active: true,
                      },
                    },
                  });
                } else if (event === "answer_delta" && validAnswerDelta(row, active.id) && row.sequence > operation.lastAnswerSeq) {
                  operation.lastAnswerSeq = row.sequence;
                  operation.bufferedDelta += row.delta;
                  operation.bufferedSeq = row.sequence;
                  scheduleDeltaFlush(operation);
                } else if (event === "answer_replace" && validAnswerReplace(row, active.id) && row.sequence > operation.lastAnswerSeq) {
                  cancelScheduledFlush(operation);
                  operation.bufferedDelta = "";
                  operation.lastAnswerSeq = row.sequence;
                  const next = { ...state.streaming };
                  if (!row.content) {
                    delete next[active.id];
                  } else {
                    const prev = next[active.id];
                    next[active.id] = {
                      messageId: active.id,
                      requestId: active.id,
                      content: row.content,
                      sequence: row.sequence,
                      verificationStatus: row.verificationStatus ?? prev?.verificationStatus ?? "pending",
                      active: true,
                    };
                  }
                  update({ streaming: next });
                }
              }
              event = "";
              payload = "";
              continue;
            }
            if (
              !record(row) ||
              row.question !== message ||
              (operation.id && row.id !== operation.id) ||
              (conversationId && row.conversationId !== conversationId)
            )
              throw new ApiError("Phản hồi trợ lý không hợp lệ", 502);
            if (event === "started" && !operation.id && row.state === "PROCESSING") {
              operation.id = row.id;
              receive(row, operation);
              if (current === operation) onStarted?.(row.conversationId ?? row.id);
              if (operation.stopRequested) void stop(operation);
            } else if (
              operation.id &&
              ((event === "done" &&
                ["ANSWERED", "CLARIFY", "KAG_ABSTAINED", "CANCELLED"].includes(row.state)) ||
                (event === "error" && row.state === "UNAVAILABLE"))
            ) {
              if (operation.stopRequested) await operation.stopTask;
              if (current !== operation || operation.disposed) return false;
              if (!operation.terminal) {
                receive(row, operation);
                operation.terminal = row;
              }
              return operation.terminal.state !== "CANCELLED";
            } else throw new ApiError("Sự kiện trả lời không hợp lệ", 502);
            event = "";
            payload = "";
          } else if (line !== "") throw new ApiError("Sự kiện trả lời không hợp lệ", 502);
        }
      }
      if (operation.terminal) return operation.terminal.state !== "CANCELLED";
      throw new ApiError("Phản hồi trợ lý chưa đầy đủ", 502);
    } catch (error) {
      if (operation.stopRequested) await operation.stopTask;
      if (operation.disposed || current !== operation) return false;
      if (operation.terminal) return operation.terminal.state !== "CANCELLED";
      const status = error instanceof ApiError ? error.status : -1;
      const unavailable = status >= 500 && status <= 599;
      update({
        observed: unavailable ? "unavailable" : status === 0 ? "offline" : "error",
        requestError: unavailable
          ? unavailableMessage
          : status === 429
            ? "KAG đang bận. Chờ lượt trước kết thúc rồi kiểm tra lịch sử."
            : status === 0
              ? "Mất kết nối máy chủ. Tải lại lịch sử để kiểm tra kết quả trước khi gửi lại."
              : status === 401
                ? "Phiên đã hết hạn. Vui lòng đăng nhập lại."
                : status === 403
                  ? "Bạn không có quyền gửi câu hỏi."
                  : status === 422 || status === 400
                    ? "Câu hỏi không hợp lệ. Hãy kiểm tra nội dung."
                    : "Không gửi được câu hỏi. Hãy thử lại.",
        ...(status === 401 ? { rows: [] } : {}),
      });
      // Read persisted outcome once after processing errors; never resend inference.
      if (unavailable) await loadHistory(false, conversationId);
      return false;
    } finally {
      cancelScheduledFlush(operation);
      operation.bufferedDelta = "";
      operation.controller.abort();
      await reader?.cancel().catch(() => {});
      if (current === operation) {
        current = undefined;
        const streaming = operation.id ? settleStreaming(operation.id, operation.terminal?.state ?? "UNAVAILABLE") : state.streaming;
        update({ busy: false, stopping: false, streaming });
      }
    }
  }
  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load,
    loadMore: () => loadHistory(true),
    submit,
    renameConversation: async (id: string, title: string) => {
      if (state.busy || state.loading || state.loadingMore)
        throw new ApiError("Hãy chờ tải lịch sử hoặc dừng trả lời trước khi đổi tên.");
      const normalized = title.trim();
      if (!normalized || normalized.length > 200)
        throw new ApiError("Tên cuộc trò chuyện cần từ 1 đến 200 ký tự.");
      await api(`/chat/${encodeURIComponent(id)}`, send("PATCH", { title: normalized }));
      update({
        rows: state.rows.map((row) =>
          row.id === id ? { ...row, conversationTitle: normalized } : row,
        ),
      });
    },
    removeConversation: async (id: string) => {
      if (state.loading || state.loadingMore || (state.busy && state.currentId === id))
        throw new ApiError("Hãy chờ tải lịch sử hoặc dừng trả lời trước khi xóa.");
      await api(`/chat/${encodeURIComponent(id)}`, send("DELETE"));
      // A concurrent reply can trigger a history refresh that still includes this conversation.
      await history;
      const removedIds = new Set(
        state.rows.filter((row) => (row.conversationId ?? row.id) === id).map((row) => row.id),
      );
      const nextStreaming = { ...state.streaming };
      for (const turnId of removedIds) delete nextStreaming[turnId];
      update({
        rows: state.rows.filter((row) => (row.conversationId ?? row.id) !== id),
        streaming: nextStreaming,
        ...(state.currentId === id ? { currentId: undefined, requestError: "", observed: "idle" } : {}),
      });
    },
    cancel: async () => {
      if (current) {
        current.stopRequested = true;
        cancelScheduledFlush(current);
        current.bufferedDelta = "";
        const streaming = current.id ? settleStreaming(current.id, "CANCELLED") : state.streaming;
        update({ stopping: true, requestError: "", streaming });
        await stop(current);
      }
    },
    dispose: () => {
      if (current) {
        cancelScheduledFlush(current);
        current.bufferedDelta = "";
        current.disposed = true;
        current.controller.abort();
        current = undefined;
        update({ busy: false, stopping: false });
      }
    },
  };
}
