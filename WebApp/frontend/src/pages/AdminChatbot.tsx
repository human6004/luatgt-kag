import { useEffect, useState, type FormEvent } from "react";
import { Badge, Button, Card, Field, Modal, Page, inputCls } from "../admin/ui";
import { useAdmin } from "../admin/store";
import { ApiError } from "../api";
import { Notice, useData } from "./shared/shared";
import type { SchemaResponse } from "./shared/KagSchemaPage";
import { GraphLibrary, useInspection } from "./shared/KagManagement";
import {
  changeChatRetrieval,
  changeLLMModel,
  loadBuilderInputs,
  loadChatRetrieval,
  loadKagConfiguration,
  loadLLMCredentials,
  loadServing,
  saveLLMCredentials,
  type ChatRetrievalValues,
} from "./shared/kag-inspection";

const modelErrors: Record<string, string> = {
  TEST_REQUIRED: "Cần kiểm thử thành công bản đã lưu trước khi áp dụng.",
  TEST_IN_PROGRESS: "Kiểm thử chưa hoàn tất. Tải lại trước khi thử tiếp.",
  RELEASE_UNAVAILABLE:
    "Chưa chọn đồ thị phục vụ. Bấm Dùng cho trợ lý trên đồ thị đã dựng trong thư viện.",
  RELEASE_MISMATCH:
    "Biểu diễn vectơ đang chọn khác biểu diễn vectơ đã dựng đồ thị. Chọn đồ thị khớp với địa chỉ kết nối và mô hình đã lưu.",
  VECTOR_IDENTITY_MISMATCH:
    "Mô hình biểu diễn vectơ không khớp đồ thị đang dùng. Chọn đồ thị đã dựng bằng mô hình này rồi bấm Dùng cho trợ lý để áp dụng cả hai.",
  ACTIVE_CONFIG_INVALID:
    "Cấu hình đang áp dụng không còn hợp lệ. Kiểm tra dữ liệu và quyền kết nối.",
  PROXY_POLICY_UNVERIFIED:
    "Chưa xác định được giới hạn lượt gọi qua máy chủ trung gian. Cần quản trị triển khai kiểm tra trước khi thử kết nối.",
  BLOCKED: "Địa chỉ kết nối chưa được hệ thống cho phép. Cần quản trị triển khai cấp quyền.",
  AUTH_FAILED: "Nhà cung cấp từ chối khóa API hoặc quyền truy cập.",
  MODEL_NOT_FOUND: "Nhà cung cấp không tìm thấy mô hình.",
  RATE_LIMITED: "Nhà cung cấp giới hạn lượt gọi. Chờ trước khi kiểm thử lại.",
  PROVIDER_ERROR: "Nhà cung cấp trả lỗi dịch vụ.",
  MODEL_MISMATCH: "Mô hình trong phản hồi không khớp mô hình đã lưu.",
  DIMENSION_MISMATCH: "Số chiều vectơ không hợp lệ hoặc vượt giới hạn kiểm thử.",
  INVALID_RESPONSE: "Nhà cung cấp trả dữ liệu không hợp lệ.",
  TIMEOUT: "Yêu cầu hết thời gian; không tự thử lại.",
  NETWORK_ERROR: "Không kết nối được nhà cung cấp qua cổng kết nối.",
};

export default function AdminChatbot() {
  const { notify } = useAdmin();
  const config = useInspection(loadKagConfiguration);
  const schema = useData<SchemaResponse>("/admin/kag/schema");
  const builderInputs = useInspection(loadBuilderInputs);
  const retrieval = useInspection(loadChatRetrieval);
  const models = useInspection(loadLLMCredentials);
  const serving = useInspection(loadServing, (value) => value.busy, (value) => {
    if (value.operation?.state === "COMPLETE") notify("Đã chuyển đồ thị dùng cho trợ lý.");
    if (value.operation?.state === "FAILED" || value.operation?.state === "INTERRUPTED")
      notify("Chưa chuyển được đồ thị dùng cho trợ lý. Xem trạng thái đồ thị để kiểm tra.", "error");
  });
  const activeRun = serving.value?.runs.find(
    (run) =>
      run.project_id === serving.value?.active?.project_id &&
      run.run_id === serving.value?.active?.run_id,
  );
  const embedding = models.value?.embedding;
  const embeddingDimension = models.value?.roles.embedding.test?.dimension;
  const embeddingMismatch = !!(
    activeRun &&
    embedding &&
    (activeRun.model_identity.split("|").at(-1) !== embedding.model ||
      (embeddingDimension != null && activeRun.dimension !== embeddingDimension))
  );

  const [modelsDirty, setModelsDirty] = useState({ chat: false, embedding: false });
  const [modelsSaving, setModelsSaving] = useState(false);
  const [modelsMessage, setModelsMessage] = useState("");
  const [modelsError, setModelsError] = useState("");
  const [modelAction, setModelAction] = useState<{
    role: "chat" | "embedding";
    action: "test" | "apply";
    revision: number;
  } | null>(null);
  const [modelRunning, setModelRunning] = useState(false);
  const [draft, setDraft] = useState<ChatRetrievalValues>();
  const [changing, setChanging] = useState(false);
  const [changeError, setChangeError] = useState("");
  const [changeMessage, setChangeMessage] = useState("");
  const [confirmation, setConfirmation] = useState<{
    action: "apply" | "restore";
    revision: number;
    values: ChatRetrievalValues;
  } | null>(null);
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState("");

  useEffect(() => {
    if (retrieval.value?.saved) setDraft({ ...retrieval.value.saved });
  }, [retrieval.value]);

  const retrievalState = retrieval.value;
  const dirtyRetrieval =
    !!draft &&
    !!retrievalState?.saved &&
    (draft.top_k !== retrievalState.saved.top_k || draft.expand !== retrievalState.saved.expand);
  const unsaved = modelsDirty.chat || modelsDirty.embedding || dirtyRetrieval;
  const validRetrieval =
    !!draft && Number.isInteger(draft.top_k) && draft.top_k >= 1 && draft.top_k <= 30;

  function reloadAll() {
    if (unsaved) return;
    setCopied(false);
    setCopyError("");
    setChangeError("");
    setChangeMessage("");
    setConfirmation(null);
    setModelsDirty({ chat: false, embedding: false });
    setModelsMessage("");
    setModelsError("");
    config.reload();
    schema.reload();
    builderInputs.reload();
    retrieval.reload();
    models.reload();
    serving.reload();
  }

  async function saveModels(event: FormEvent<HTMLFormElement>, role: "chat" | "embedding") {
    event.preventDefault();
    if (!models.value?.save_allowed) return;
    const form = event.currentTarget,
      fields = new FormData(form);
    const key = String(fields.get(`${role}_api_key`) ?? "");
    const input = {
      provider: "openai-compatible" as const,
      base_url: String(fields.get(`${role}_base_url`) ?? ""),
      model: String(fields.get(`${role}_model`) ?? ""),
      ...(key ? { api_key: key } : {}),
    };
    // Keys stay in the password input and submit scope, never in React state, URL, or snapshots.
    setModelsSaving(true);
    setModelsError("");
    setModelsMessage("");
    setCopied(false);
    try {
      const saved = await saveLLMCredentials(models.value.revision, role, input);
      models.setValue(saved);
      form.querySelectorAll<HTMLInputElement>("input[type=password]").forEach((field) => {
        field.value = "";
      });
      const message = `${key ? "Khóa API đã lưu thành công" : "Đã lưu cấu hình"} (${role === "chat" ? "mô hình trả lời" : "mô hình biểu diễn vectơ"}). Bấm Dùng cho trợ lý trên đồ thị tương thích để dùng cấu hình này.`;
      setModelsMessage(message);
      notify(message);
      setModelsDirty((current) => ({ ...current, [role]: false }));
    } catch (error) {
      const message = error instanceof ApiError
        ? error.message
        : "Không lưu được cấu hình mô hình. Hãy tải lại trước khi thử lại.";
      setModelsError(message);
      notify(message, "error");
    } finally {
      setModelsSaving(false);
    }
  }

  async function runModelAction() {
    if (!modelAction) return;
    const { role, action, revision } = modelAction;
    setModelAction(null);
    setModelRunning(true);
    setModelsError("");
    setModelsMessage("");
    try {
      const result = await changeLLMModel(role, action, revision);
      models.setValue(result);
      const model = result.roles[role];
      const applied = model.status === "APPLIED" && model.active_revision === model.saved_revision;
      if (action === "test" ? model.test?.status === "PASS" : applied) {
        const message = action === "test" ? "Kiểm tra kết nối mô hình thành công." : "Đã áp dụng mô hình.";
        setModelsMessage(message);
        notify(message);
      } else {
        const code = action === "test" ? model.test?.code ?? model.blocker : model.blocker;
        const message = (code && modelErrors[code]) ||
          (action === "test" ? "Kiểm tra kết nối mô hình chưa thành công." : "Chưa áp dụng được mô hình.");
        setModelsError(message);
        notify(message, "error");
      }
      serving.reload();
    } catch (error) {
      const message = error instanceof ApiError
        ? error.message
        : "Không thực hiện được thao tác. Tải lại trạng thái trước khi thử tiếp.";
      setModelsError(message);
      notify(message, "error");
    } finally {
      setModelRunning(false);
    }
  }

  async function updateRetrieval(
    action: "save" | "apply" | "restore",
    revision: number,
    values?: ChatRetrievalValues,
  ) {
    setChanging(true);
    setChangeError("");
    setChangeMessage("");
    setConfirmation(null);
    setCopied(false);
    try {
      await changeChatRetrieval(action, revision, values);
      const message = action === "save"
          ? "Đã lưu cấu hình. Bấm Áp dụng để dùng cho trợ lý."
          : action === "apply"
            ? "Đã áp dụng vào cấu hình hệ thống đang chạy."
            : "Đã khôi phục cấu hình trước.";
      setChangeMessage(message);
      notify(message);
      retrieval.reload();
    } catch (error) {
      const message = error instanceof ApiError
        ? error.message
        : "Không cập nhật được cấu hình. Hãy tải lại trạng thái trước khi thử lại.";
      setChangeError(message);
      notify(message, "error");
    } finally {
      setChanging(false);
    }
  }

  const value = config.value;
  const snapshot = value
    ? JSON.stringify(
        {
          ...value,
          schema_contract: schema.value
            ? {
                namespace: schema.value.identity.namespace,
                schema_sha256: schema.value.identity.schema_sha256,
                contract_sha256: schema.value.identity.contract_sha256,
              }
            : null,
          builder_target: builderInputs.value?.target ?? null,
          chat_retrieval: retrievalState ?? null,
          saved_models: models.value ?? null,
        },
        null,
        2,
      )
    : "";

  async function copySnapshot() {
    setCopying(true);
    setCopied(false);
    setCopyError("");
    try {
      if (!snapshot || !navigator.clipboard?.writeText) throw new Error();
      await navigator.clipboard.writeText(snapshot);
      setCopied(true);
    } catch {
      setCopyError("Không sao chép được. Hãy cấp quyền clipboard rồi thử lại.");
    } finally {
      setCopying(false);
    }
  }

  return (
    <Page
      title="Trợ lý"
      subtitle="Cấu hình mô hình và quản lý đồ thị dùng cho trợ lý."
      actions={
        <Button disabled={unsaved || modelsSaving || modelRunning || changing} onClick={reloadAll}>
          Tải lại
        </Button>
      }
    >
      {unsaved && <p className="mb-4 text-sm">Có thay đổi chưa lưu. Lưu trước khi tải lại.</p>}
      <div className="space-y-5">
        <Card title="Mô hình & khóa API">
          <div className="px-5 pb-5 text-sm space-y-4">
            <Notice {...models} retry={models.reload} inline />
            {models.value && (
              <>
                {models.value.error_code && (
                  <p role="alert" className="text-red-700">
                    Không đọc hoặc ghi được thông tin xác thực đã lưu. Cần kiểm tra tệp và quyền phía
                    triển khai.
                  </p>
                )}
                <p className="text-muted">
                  Model trả lời soạn câu trả lời. Embedding tìm nguồn liên quan. Nút Dùng cho trợ lý sử dụng cấu hình đã lưu.
                </p>
                {!models.value.save_allowed && !models.value.error_code && (
                  <p>
                    Chưa được phép lưu. Cần quản trị triển khai kiểm tra quyền và phiên bản cấu
                    hình.
                  </p>
                )}
                <div className="grid gap-6 md:grid-cols-2">
                  {(["embedding", "chat"] as const).map((role) => (
                    <form
                      key={`${role}-${models.value?.roles[role].saved_revision}`}
                      onSubmit={(event) => void saveModels(event, role)}
                      onChange={() => {
                        setModelsDirty((current) => ({ ...current, [role]: true }));
                        setModelsMessage("");
                      }}
                      autoComplete="off"
                      className="min-w-0 space-y-3 rounded-xl border border-line bg-bg/50 p-4"
                    >
                      <fieldset
                        disabled={
                          modelsSaving ||
                          modelRunning ||
                          models.loading ||
                          !models.value?.save_allowed
                        }
                        className="min-w-0 space-y-3"
                      >
                        <legend className="font-semibold text-navy mb-2">
                          {role === "embedding"
                            ? "1A. Mô hình biểu diễn vectơ (cần trước khi Dựng đồ thị)"
                            : "1B. Mô hình trả lời (cần trước khi Dùng cho trợ lý)"}
                        </legend>
                        <div className="space-y-1 text-xs">
                          <p>
                            Bản lưu:{" "}
                            <strong>{models.value?.[role]?.model ?? "Chưa lưu mô hình"}</strong>.
                            {modelsDirty[role] && " Có thay đổi chưa lưu."}
                          </p>
                          <p>
                            Kiểm tra kết nối:{" "}
                            <strong>
                              {models.value?.roles[role].test?.status === "PASS"
                                ? "Thành công"
                                : models.value?.roles[role].test?.status === "FAIL"
                                  ? "Lỗi kết nối"
                                  : models.value?.roles[role].test?.status === "BLOCKED"
                                    ? "Chưa thể kiểm tra"
                                    : "Chưa kiểm tra"}
                            </strong>
                          </p>
                          <p>
                            Áp dụng cho trợ lý:{" "}
                            <strong>
                              {models.value?.roles[role].status === "APPLIED"
                                ? "Đang dùng"
                                : "Chưa áp dụng"}
                            </strong>
                          </p>
                          {models.value?.roles[role].active &&
                            models.value.roles[role].status !== "APPLIED" && (
                              <p className="text-muted break-words">
                                Đang dùng bản trước: {models.value.roles[role].active?.model}.
                              </p>
                            )}
                        </div>
                        <Field label="Giao thức API">
                          <select
                            name={`${role}_provider`}
                            className={inputCls}
                            defaultValue="openai-compatible"
                          >
                            <option value="openai-compatible">Tương thích OpenAI</option>
                          </select>
                        </Field>
                        <Field label="Địa chỉ kết nối">
                          <input
                            name={`${role}_base_url`}
                            type="url"
                            required
                            maxLength={2048}
                            className={inputCls}
                            defaultValue={models.value?.[role]?.base_url ?? ""}
                          />
                        </Field>
                        <Field label="Tên mô hình">
                          <input
                            name={`${role}_model`}
                            required
                            maxLength={200}
                            className={inputCls}
                            defaultValue={models.value?.[role]?.model ?? ""}
                          />
                        </Field>
                        <Field
                          label="Khóa API"
                          hint={
                            models.value?.[role]?.key_configured
                              ? "Đã lưu khóa; giá trị được ẩn. Để trống để giữ khóa, nhập khóa mới rồi Lưu để thay thế."
                              : "Chưa thiết lập. Lần lưu đầu cần nhập khóa."
                          }
                        >
                          <input
                            name={`${role}_api_key`}
                            type="password"
                            autoComplete="new-password"
                            maxLength={4096}
                            required={!models.value?.[role]?.key_configured}
                            className={inputCls}
                          />
                        </Field>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            type="submit"
                            variant="dark"
                            disabled={
                              !modelsDirty[role] ||
                              modelsSaving ||
                              models.loading ||
                              !models.value?.save_allowed
                            }
                          >
                            Lưu {role === "chat" ? "mô hình trả lời" : "mô hình biểu diễn vectơ"}
                          </Button>
                          {modelsDirty[role] && (
                            <Button
                              type="button"
                              onClick={(event) => {
                                event.currentTarget.form?.reset();
                                setModelsDirty((current) => ({ ...current, [role]: false }));
                                setModelsError("");
                              }}
                            >
                              Hủy thay đổi
                            </Button>
                          )}
                        </div>
                      </fieldset>
                      {modelsDirty[role] && (
                        <p className="text-xs text-muted">
                          Thay đổi chưa lưu. Cần lưu trước khi kiểm thử.
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2 pt-1">
                        <Button
                          type="button"
                          disabled={
                            modelsDirty[role] ||
                            modelsSaving ||
                            modelRunning ||
                            !models.value?.roles[role].actions.test
                          }
                          onClick={() => {
                            if (models.value)
                              setModelAction({
                                role,
                                action: "test",
                                revision: models.value.revision,
                              });
                          }}
                        >
                          Kiểm tra {role === "chat" ? "mô hình trả lời" : "mô hình biểu diễn vectơ"}
                        </Button>
                        <Button
                          type="button"
                          disabled={
                            modelsDirty[role] ||
                            modelsSaving ||
                            modelRunning ||
                            (role === "embedding" && embeddingMismatch) ||
                            !models.value?.roles[role].actions.apply
                          }
                          onClick={() => {
                            if (models.value)
                              setModelAction({
                                role,
                                action: "apply",
                                revision: models.value.revision,
                              });
                          }}
                        >
                          Áp dụng {role === "chat" ? "mô hình trả lời" : "mô hình biểu diễn vectơ"}
                        </Button>
                      </div>
                      {models.value?.roles[role].test?.code &&
                        models.value.roles[role].test?.code !==
                          models.value.roles[role].blocker && (
                          <p className="text-xs break-words text-amber-800">
                            {modelErrors[models.value.roles[role].test!.code!]}
                          </p>
                        )}
                      {(models.value?.roles[role].blocker ||
                        (role === "embedding" && embeddingMismatch)) && (
                        <p role="status" className="text-xs break-words text-muted">
                          {
                            modelErrors[
                              role === "embedding" && embeddingMismatch
                                ? "VECTOR_IDENTITY_MISMATCH"
                                : models.value!.roles[role].blocker!
                            ]
                          }
                        </p>
                      )}
                    </form>
                  ))}
                </div>
                <p className="text-xs text-muted">
                  Kiểm tra kết nối gửi tối đa 1 yêu cầu thật và có thể phát sinh phí; chỉ gửi sau
                  xác nhận. Khi dựng đồ thị, hệ thống dùng biểu diễn vectơ đã lưu và kiểm tra thành công
                  (không cần chờ Áp dụng cho trợ lý).
                </p>
                <p className="text-xs text-muted">
                  Embedding phải cùng tên model và số chiều với đồ thị. Khi cần xác định số chiều,
                  nút Dùng cho trợ lý gửi một lượt kiểm tra Embedding.
                </p>
              </>
            )}
            {modelsMessage && (
              <p role="status" className="text-emerald-700">
                {modelsMessage}
              </p>
            )}
            {modelsError && (
              <p role="alert" className="text-red-700">
                {modelsError}
              </p>
            )}
            {modelRunning && <p role="status">Đang kiểm tra hoặc áp dụng mô hình…</p>}
          </div>
        </Card>
      </div>
      <GraphLibrary
        serving={serving}
        embedding={embedding ? { model: embedding.model, dimension: embeddingDimension } : undefined}
        searchOptions={
          <Card title="Tùy chọn tìm kiếm khi trả lời trợ lý">
            <div className="px-5 pb-5 text-sm space-y-3">
              <p>Chọn số nguồn cần tìm và tìm thêm nội dung qua các quan hệ trong đồ thị.</p>
              <p className="text-muted">
                Câu trả lời cần trích dẫn nguồn. Không đủ căn cứ để trả lời thì hệ thống dừng trả
                lời.
              </p>
              <Notice {...retrieval} retry={retrieval.reload} inline />
              {retrievalState && (
                <>
                  {retrievalState.error_code && (
                    <p role="alert" className="text-red-700">
                      {retrievalState.error_code === "CONFIG_INVALID"
                        ? "Cấu hình đã lưu không hợp lệ. Cần kiểm tra phía triển khai."
                        : "Không đọc hoặc ghi được cấu hình đã lưu. Cần kiểm tra quyền truy cập."}
                    </p>
                  )}
                  {retrievalState.active && (
                    <p>
                      Đang áp dụng: {retrievalState.active.top_k} kết quả nguồn; tìm thêm nội dung
                      liên quan {retrievalState.active.expand ? "bật" : "tắt"}.
                    </p>
                  )}
                  {retrievalState.saved && (
                    <p>
                      {retrievalState.persisted ? "Đã lưu" : "Mặc định chưa lưu"}:{" "}
                      {retrievalState.saved.top_k} kết quả nguồn; tìm thêm nội dung liên quan{" "}
                      {retrievalState.saved.expand ? "bật" : "tắt"}.
                      {retrievalState.pending && " Chờ áp dụng."}
                    </p>
                  )}
                  {!retrievalState.runtime_idle && (
                    <p>
                      Hệ thống đang bận hoặc chưa thể đổi cấu hình an toàn. Thử áp dụng hoặc khôi
                      phục sau.
                    </p>
                  )}
                  {draft && retrievalState.saved && (
                    <>
                      <div className="grid gap-4 sm:grid-cols-2 items-end">
                        <Field label="Số kết quả nguồn (1–10)">
                          <input
                            type="number"
                            min={1}
                            max={30}
                            step={1}
                            className={inputCls}
                            value={draft.top_k}
                            disabled={changing || !retrievalState.actions.save}
                            onChange={(event) =>
                              setDraft({ ...draft, top_k: Number(event.target.value) })
                            }
                          />
                        </Field>
                        <label className="flex items-center gap-2 min-h-10">
                          <input
                            type="checkbox"
                            checked={draft.expand}
                            disabled={changing || !retrievalState.actions.save}
                            onChange={(event) =>
                              setDraft({ ...draft, expand: event.target.checked })
                            }
                          />{" "}
                          Tìm thêm nội dung liên quan
                        </label>
                      </div>
                      {!validRetrieval && (
                        <p role="alert" className="text-red-700">
                          Số kết quả nguồn phải là số nguyên từ 1 đến 10.
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          disabled={
                            changing ||
                            retrieval.loading ||
                            !retrievalState.actions.save ||
                            !dirtyRetrieval ||
                            !validRetrieval
                          }
                          onClick={() =>
                            void updateRetrieval("save", retrievalState.revision, draft)
                          }
                        >
                          Lưu
                        </Button>
                        <Button
                          disabled={
                            changing ||
                            retrieval.loading ||
                            dirtyRetrieval ||
                            !retrievalState.actions.apply
                          }
                          onClick={() =>
                            setConfirmation({
                              action: "apply",
                              revision: retrievalState.revision,
                              values: retrievalState.saved!,
                            })
                          }
                        >
                          Áp dụng
                        </Button>
                        <Button
                          disabled={
                            changing ||
                            retrieval.loading ||
                            dirtyRetrieval ||
                            !retrievalState.actions.restore
                          }
                          onClick={() =>
                            setConfirmation({
                              action: "restore",
                              revision: retrievalState.revision,
                              values: retrievalState.previous!,
                            })
                          }
                        >
                          Khôi phục
                        </Button>
                        {dirtyRetrieval && (
                          <Button
                            disabled={changing || retrieval.loading}
                            onClick={() => setDraft({ ...retrievalState.saved! })}
                          >
                            Hủy thay đổi
                          </Button>
                        )}
                      </div>
                      {dirtyRetrieval && (
                        <p className="text-muted">
                          Thay đổi trên form chưa lưu. Lưu trước khi áp dụng hoặc khôi phục.
                        </p>
                      )}
                    </>
                  )}
                </>
              )}
              {changing && <p role="status">Đang cập nhật cấu hình…</p>}
              {changeMessage && (
                <p role="status" className="text-emerald-700">
                  {changeMessage}
                </p>
              )}
              {changeError && (
                <p role="alert" className="text-red-700">
                  {changeError}
                </p>
              )}
            </div>
          </Card>
        }
      />
      <details className="mt-5 text-sm">
        <summary className="underline cursor-pointer">Chi tiết kỹ thuật cấu hình</summary>
        <pre className="whitespace-pre-wrap break-all text-xs mt-3">{snapshot}</pre>
        <Button disabled={copying} onClick={() => void copySnapshot()}>
          Sao chép cấu hình
        </Button>
        {copied && <p>Đã sao chép.</p>}
        {copyError && <p role="alert">{copyError}</p>}
      </details>
      <Modal
        open={confirmation !== null}
        title={
          confirmation?.action === "restore"
            ? "Khôi phục cấu hình trước"
            : "Áp dụng cấu hình đã lưu"
        }
        onClose={() => setConfirmation(null)}
        footer={
          <>
            <Button onClick={() => setConfirmation(null)}>Hủy</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (confirmation) void updateRetrieval(confirmation.action, confirmation.revision);
              }}
            >
              Xác nhận
            </Button>
          </>
        }
      >
        {confirmation && (
          <p>
            Đặt {confirmation.values.top_k} kết quả nguồn; tìm thêm nội dung liên quan{" "}
            {confirmation.values.expand ? "bật" : "tắt"} cho các câu hỏi trợ lý tiếp theo.{" "}
            {confirmation.action === "restore" && "Bản đã lưu cũng được thay bằng bản khôi phục."}{" "}
            Câu hỏi đang xử lý không bị thay đổi.
          </p>
        )}
      </Modal>

      <Modal
        open={modelAction !== null}
        title={modelAction?.action === "test" ? "Kiểm thử nhà cung cấp thực" : "Áp dụng mô hình phục vụ"}
        onClose={() => setModelAction(null)}
        footer={
          <>
            <Button onClick={() => setModelAction(null)}>Hủy</Button>
            <Button variant="primary" onClick={() => void runModelAction()}>
              Xác nhận
            </Button>
          </>
        }
      >
        {modelAction && (
          <p>
            {modelAction.role === "chat" ? "mô hình trả lời" : "mô hình biểu diễn vectơ"}:{" "}
            {modelAction.action === "test"
              ? "gửi tối đa một yêu cầu tới mô hình, có thể phát sinh phí. Không tự thử lại hoặc đổi bản đang áp dụng."
              : "áp dụng bản đã kiểm tra cho các câu hỏi tiếp theo khi tương thích với dữ liệu. Giữ bản đang áp dụng nếu thao tác thất bại; không dựng lại đồ thị."}
          </p>
        )}
      </Modal>
    </Page>
  );
}
