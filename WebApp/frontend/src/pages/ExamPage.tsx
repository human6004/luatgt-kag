import { useEffect, useRef, useState } from "react";
import { useBlocker, useSearchParams } from "react-router-dom";

import { api, ApiError, send } from "../api";
import { useAdmin } from "../admin/store";

import { Button, Card, Field, LoadingIndicator, Modal, NavLinkButton, Page, inputCls } from "../admin/ui";

import { Asset, Notice, useData, useTask } from "./shared/shared";

import type { ExamRule } from "./shared/QuestionBankSettings";

type Question = {
  questionId: string;
  text: string;
  chapter: number;
  options: string[];
  imageKey?: string;
  correctAnswer?: number;
  critical?: boolean;
  explanation?: string;
};

type Exam = {
  id: string;
  license: string;
  ruleset: string;
  expiresAt: string;
  serverTime: string;
  startedAt: string;
  questions: Question[];
  answers: Record<string, number>;
  submittedAt: string | null;
  score?: number;
  passed?: boolean;
  criticalFailed?: boolean;
  minimumCorrect?: number;
  durationMinutes?: number;
};

type History = {
  id: string;
  license: string;
  total: number;
  startedAt: string;
  expiresAt?: string;
  submittedAt: string | null;
  score: number | null;
  passed: boolean | null;
  criticalFailed: boolean | null;
};

const activeExamKey = "luatgt-active-exam";

export default function ExamPage() {
  const [params, setParams] = useSearchParams();
  const { notify } = useAdmin();
  const rules = useData<ExamRule[]>("/exam-rules"),
    history = useData<History[]>("/exams"),
    task = useTask();

  const ruleParam = params.get("rule") || params.get("cls") || "";
  const [exam, setExam] = useState<Exam | null>(null),
    [current, setCurrent] = useState(0),
    [left, setLeft] = useState(0);
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    !!exam && !exam.submittedAt && currentLocation.pathname !== nextLocation.pathname,
  );
  const leaving = blocker.state === "blocked";
  const deadline = useRef(0);
  const [storedAttemptId, setStoredAttemptId] = useState(() => sessionStorage.getItem(activeExamKey));
  const [autoResume, setAutoResume] = useState(true);
  const resumeId = autoResume
    ? storedAttemptId ?? history.value?.find((attempt) =>
        !attempt.submittedAt && Date.parse(attempt.expiresAt ?? "") > Date.now(),
      )?.id
    : undefined;

  const [flags, setFlags] = useState<Set<string>>(new Set()),
    [confirm, setConfirm] = useState(false),
    [wrongOnly, setWrongOnly] = useState(false);

  const selected =
    rules.value?.find(
      (r) => r.rule_id === ruleParam || r.class_code.toLowerCase() === ruleParam.toLowerCase(),
    ) ?? rules.value?.[0];

  function setRuleId(id: string) {
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("cls");
      if (!id) next.delete("rule");
      else next.set("rule", id);
      return next;
    });
  }

  function accept(value: Exam) {
    setExam(value);
    if (!value.submittedAt) sessionStorage.setItem(activeExamKey, value.id);
    else if (sessionStorage.getItem(activeExamKey) === value.id) sessionStorage.removeItem(activeExamKey);

    const remaining = Math.max(0, Date.parse(value.expiresAt) - Date.parse(value.serverTime));
    deadline.current = Date.now() + remaining;
    setLeft(Math.ceil(remaining / 1000));
  }

  function openAttempt(value: Exam) {
    accept(value);
    const unanswered = value.questions.findIndex((question) => value.answers[question.questionId] === undefined);
    setCurrent(value.submittedAt ? 0 : Math.max(0, unanswered));
    setFlags(new Set());
    setWrongOnly(false);
  }

  async function open(id: string) {
    setAutoResume(false);
    openAttempt(await api<Exam>(`/exams/${id}`));
  }

  useEffect(() => {
    if (!resumeId) return;
    const controller = new AbortController();
    void task.run(async () => {
      try {
        const value = await api<Exam>(`/exams/${resumeId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        openAttempt(value);
        setAutoResume(false);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (storedAttemptId === resumeId && error instanceof ApiError && [400, 404].includes(error.status)) {
          if (sessionStorage.getItem(activeExamKey) === resumeId) sessionStorage.removeItem(activeExamKey);
          setStoredAttemptId(null);
          return;
        }
        setAutoResume(false);
        throw error;
      }
    });
    return () => controller.abort();
  }, [resumeId]);

  useEffect(() => {
    if (!exam || exam.submittedAt) return;
    const syncTime = () => setLeft(Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000)));
    const timer = window.setInterval(syncTime, 1000);
    document.addEventListener("visibilitychange", syncTime);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", syncTime);
    };
  }, [exam?.id, exam?.submittedAt]);

  async function submit() {
    if (!exam || task.busy) return;
    await task.run(async () => {
      accept(await api<Exam>(`/exams/${exam.id}/submit`, send("POST")));
      notify("Đã nộp bài thi.");
      setConfirm(false);
      history.reload();
    });
  }

  useEffect(() => {
    if (exam && !exam.submittedAt && left === 0 && !leaving && !task.busy && !task.error) void submit();
  }, [left, exam?.id, exam?.submittedAt, leaving, task.busy, task.error]);

  useEffect(() => {
    if (exam?.submittedAt && blocker.state === "blocked") blocker.reset();
  }, [exam?.submittedAt, blocker]);

  function cancelLeave() {
    if (task.busy || blocker.state !== "blocked") return;
    task.clearError();
    blocker.reset();
  }

  async function discard() {
    if (!exam || exam.submittedAt || blocker.state !== "blocked" || task.busy) return;
    await task.run(async () => {
      try {
        await api(`/exams/${exam.id}`, send("DELETE"));
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error;
      }
      if (sessionStorage.getItem(activeExamKey) === exam.id) sessionStorage.removeItem(activeExamKey);
      notify("Đã bỏ bài thi.");
      blocker.proceed();
    });
  }

  function choose(questionId: string, selected: number) {
    if (!exam || task.busy || exam.submittedAt || left <= 0) return;
    void task.run(async () =>
      accept(await api<Exam>(`/exams/${exam.id}/answers/${questionId}`, send("PUT", { selected }))),
    );
  }

  function toggleFlag(id: string) {
    setFlags((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  useEffect(() => {
    if (!exam || exam.submittedAt || confirm || leaving) return;

    const handler = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input,select,textarea")) return;
      const question = exam.questions[current];
      const number = Number(e.key);
      if (number >= 1 && number <= question.options.length) choose(question.questionId, number - 1);
      else if (e.key === "ArrowRight")
        setCurrent((i) => Math.min(exam.questions.length - 1, i + 1));
      else if (e.key === "ArrowLeft") setCurrent((i) => Math.max(0, i - 1));
      else if (e.key.toLowerCase() === "f") toggleFlag(question.questionId);
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [exam, current, confirm, leaving, task.busy, left]);

  function close() {
    setExam(null);
    setConfirm(false);
    setWrongOnly(false);
    history.reload();
  }

  if (!exam && resumeId)
    return (
      <Page title="Thi thử lý thuyết">
        <LoadingIndicator inline compact={false} label="Đang mở bài thi…" className="py-12" />
      </Page>
    );

  if (!exam)
    return (
      <Page
        title="Thi thử lý thuyết"
        // subtitle="Chọn bộ câu hỏi và hạng giấy phép lái xe để luyện thi."
        actions={<NavLinkButton to="/on-thi">Ôn tập theo chương</NavLinkButton>}
      >
        <Notice loading={rules.loading || history.loading} />
        <Notice error={rules.error} retry={rules.reload} />
        <Notice error={history.error} retry={history.reload} />
        <Notice error={task.error} />
        <div className="grid min-w-0 gap-6 lg:grid-cols-2 items-start">
          <Card title="Chọn bài thi">
            <div className="px-5 pb-5 space-y-5">
              {selected ? (
                <>
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                    <Field label="Bộ câu hỏi">
                      <select
                        aria-label="Bộ câu hỏi"
                        className={inputCls}
                        value={selected.set_id}
                        disabled={task.busy || rules.loading}
                        onChange={(e) =>
                          setRuleId(
                            rules.value?.find((r) => r.set_id === e.target.value)?.rule_id || "",
                          )
                        }
                      >
                        {Array.from(
                          new Map((rules.value || []).map((r) => [r.set_id, r.set_name])),
                        ).map(([id, name]) => (
                          <option key={id} value={id}>
                            {name}
                          </option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Hạng thi">
                      <select
                        aria-label="Hạng thi"
                        className={inputCls}
                        value={selected.rule_id}
                        disabled={task.busy || rules.loading}
                        onChange={(e) => setRuleId(e.target.value)}
                      >
                        {rules.value
                          ?.filter((r) => r.set_id === selected.set_id)
                          .map((r) => (
                            <option key={r.rule_id} value={r.rule_id}>
                              Hạng {r.class_code}
                            </option>
                          ))}
                      </select>
                    </Field>
                  </div>
                  <dl className="grid grid-cols-3 gap-3 border-y border-line py-4 text-sm">
                    <div>
                      <dt className="text-xs text-muted">Số câu</dt>
                      <dd className="mt-1 font-semibold text-navy">
                        {selected.total_questions} câu
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted">Thời gian</dt>
                      <dd className="mt-1 font-semibold text-navy">
                        {selected.duration_minutes} phút
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted">Điểm đạt</dt>
                      <dd className="mt-1 font-semibold text-navy">
                        {selected.minimum_correct}/{selected.total_questions}
                      </dd>
                    </div>
                  </dl>
                  {selected.fail_on_critical && (
                    <p className="text-sm text-muted">Không sai hoặc bỏ trống câu điểm liệt.</p>
                  )}
                  <Button
                    variant="primary"
                    className="w-full sm:w-auto"
                    disabled={task.busy || rules.loading || (autoResume && history.loading)}
                    onClick={() =>
                      void task.run(async () => {
                        setAutoResume(false);
                        openAttempt(
                          await api<Exam>("/exams", send("POST", { ruleId: selected.rule_id })),
                        );
                      })
                    }
                  >
                    {task.busy ? "Đang tạo bài thi…" : "Bắt đầu thi"}
                  </Button>
                </>
              ) : !rules.loading && !rules.error ? (
                <div className="space-y-3">
                  <p className="font-medium text-navy">Chưa có đề thi đang áp dụng</p>
                  <p className="text-sm leading-6 text-muted">
                    Người quản lý cần cấu hình đề thi và xuất bản đủ câu hỏi. Bạn không cần tự thiết
                    lập quy tắc.
                  </p>
                </div>
              ) : (
                !rules.loading && (
                  <p className="text-sm text-muted">
                    Chưa tải được danh sách bài thi. Vui lòng thử lại.
                  </p>
                )
              )}
            </div>
          </Card>
          <Card title="Lịch sử thi">
            <div className="px-5 pb-5 space-y-3">
              {history.value?.map((h) => (
                <div
                  key={h.id}
                  className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3"
                >
                  <span>
                    Hạng {h.license} · {new Date(h.startedAt).toLocaleString("vi-VN")} ·{" "}
                    {h.submittedAt
                      ? `${h.score}/${h.total} · ${h.passed ? "Đạt" : "Không đạt"
                      }${h.criticalFailed ? " · Sai câu điểm liệt" : ""}`
                      : Date.parse(h.expiresAt ?? "") <= Date.now() ? "Hết giờ" : "Chưa nộp"}
                  </span>
                  <Button disabled={task.busy} onClick={() => void task.run(() => open(h.id))}>
                    {h.submittedAt || Date.parse(h.expiresAt ?? "") <= Date.now() ? "Xem bài" : "Tiếp tục"}
                  </Button>
                </div>
              ))}
              {history.value?.length === 0 && <p className="text-muted">Chưa có bài thi.</p>}
            </div>
          </Card>
        </div>
      </Page>
    );

  if (exam.submittedAt) {
    const questions = exam.questions.filter(
      (q) => !wrongOnly || exam.answers[q.questionId] !== q.correctAnswer,
    );

    return (
      <Page
        title={exam.passed ? "Kết quả: Đạt" : "Kết quả: Không đạt"}
        subtitle={`Hạng ${exam.license} · ${exam.score}/${exam.questions.length} câu đúng`}
        actions={<Button onClick={close}>Chọn đề khác</Button>}
      >
        <Notice error={task.error} />
        {exam.criticalFailed && (
          <p className="mb-4 text-red-700">Có câu điểm liệt trả lời sai hoặc bỏ trống.</p>
        )}
        <label className="block mb-5 text-sm">
          <input
            type="checkbox"
            checked={wrongOnly}
            onChange={(e) => setWrongOnly(e.target.checked)}
          />{" "}
          Chỉ xem câu sai hoặc bỏ trống
        </label>
        <div className="space-y-4">
          {questions.map((q) => (
            <Card
              key={q.questionId}
              title={`Chương ${q.chapter}${q.critical ? " · Câu điểm liệt" : ""}`}
            >
              <div className="p-5 space-y-3">
                <p className="font-medium">{q.text}</p>
                {q.imageKey && (
                  <Asset
                    id={q.questionId}
                    path={`/exams/${exam.id}/questions/${q.questionId}/media`}
                    alt="Ảnh câu hỏi"
                  />
                )}
                <ol className="space-y-2">
                  {q.options.map((label, i) => (
                    <li
                      key={i}
                      className={i === q.correctAnswer ? "font-semibold text-emerald-700" : ""}
                    >
                      {i + 1}. {label}
                      {i === q.correctAnswer ? " · Đáp án đúng" : ""}
                      {exam.answers[q.questionId] === i ? " · Bạn chọn" : ""}
                    </li>
                  ))}
                </ol>
                {exam.answers[q.questionId] === undefined && (
                  <p className="text-red-700">Bạn chưa trả lời câu này.</p>
                )}
                {q.explanation && <p>{q.explanation}</p>}
              </div>
            </Card>
          ))}
        </div>
      </Page>
    );
  }

  const q = exam.questions[current],
    answered = Object.keys(exam.answers).length;
  const marked = flags.has(q.questionId);

  return (
    <Page
      title={`Thi thử hạng ${exam.license}`}
      subtitle={`Câu ${current + 1}/${exam.questions.length} · Đã trả lời ${answered}`}
      actions={<NavLinkButton to="/on-thi">Rời bài thi</NavLinkButton>}
    >
      <Notice error={!confirm && !leaving ? task.error : undefined} />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div>
          <Card>
            <div className="relative p-5 space-y-4">
              <Button
                aria-label="Đánh dấu xem lại"
                aria-pressed={marked}
                variant={marked ? "primary" : "ghost"}
                className="group absolute right-5 top-5 size-10 px-0!"
                onClick={() => toggleFlag(q.questionId)}
              >
                <svg
                  aria-hidden="true"
                  className="size-[18px] shrink-0"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M5 21V4" />
                  <path d="M5 5h14l-3 4 3 4H5z" fill={marked ? "currentColor" : "none"} />
                </svg>
                <span
                  aria-hidden="true"
                  className="pointer-events-none invisible absolute right-full top-1/2 z-10 mr-2 -translate-y-1/2 whitespace-nowrap rounded-md bg-navy px-2 py-1 text-xs text-bg group-hover:visible group-focus-visible:visible"
                >
                  {marked ? "Bỏ đánh dấu" : "Đánh dấu xem lại"}
                </span>
              </Button>
              <p className="pr-12 text-lg font-medium">{q.text}</p>
              {q.imageKey && (
                <Asset
                  id={q.questionId}
                  path={`/exams/${exam.id}/questions/${q.questionId}/media`}
                  alt="Ảnh câu hỏi"
                />
              )}
              {q.options.map((label, i) => (
                <Button
                  key={i}
                  aria-pressed={exam.answers[q.questionId] === i}
                  variant={exam.answers[q.questionId] === i ? "dark" : "outline"}
                  className="w-full justify-start text-left"
                  disabled={task.busy || left <= 0}
                  onClick={() => choose(q.questionId, i)}
                >
                  {i + 1}. {label}
                </Button>
              ))}
            </div>
          </Card>
          <div className="mt-4 flex justify-between gap-3">
            <Button disabled={current === 0} onClick={() => setCurrent((i) => i - 1)}>
              Câu trước
            </Button>
            <Button
              disabled={current === exam.questions.length - 1}
              onClick={() => setCurrent((i) => i + 1)}
            >
              Câu tiếp
            </Button>
          </div>
        </div>
        <aside className="space-y-4">
          <p
            role="timer"
            aria-label="Thời gian còn lại"
            className={`font-mono text-4xl ${left <= 60 ? "text-red-700" : "text-navy"}`}
          >
            {String(Math.floor(left / 60)).padStart(2, "0")}:{String(left % 60).padStart(2, "0")}
          </p>
          <div className="grid grid-cols-6 gap-2">
            {exam.questions.map((question, i) => (
              <Button
                key={question.questionId}
                aria-label={`Câu ${i + 1}${flags.has(question.questionId) ? ", đánh dấu" : ""}`}
                aria-current={i === current ? "step" : undefined}
                variant={exam.answers[question.questionId] === undefined ? "outline" : "dark"}
                onClick={() => setCurrent(i)}
              >
                {i + 1}
                {flags.has(question.questionId) ? " *" : ""}
              </Button>
            ))}
          </div>
          <Button variant="primary" disabled={task.busy} onClick={() => setConfirm(true)}>
            Nộp bài
          </Button>
        </aside>
      </div>
      <Modal
        open={confirm && !leaving}
        title="Nộp bài thi?"
        onClose={() => setConfirm(false)}
        footer={
          <>
            <Button onClick={() => setConfirm(false)}>Làm tiếp</Button>
            <Button disabled={task.busy} onClick={() => void submit()}>
              Nộp bài
            </Button>
          </>
        }
      >
        <Notice error={task.error} />
        <p>
          Còn {exam.questions.length - answered} câu chưa trả lời. Câu bỏ trống được tính là sai.
        </p>
      </Modal>
      <Modal
        open={leaving}
        title="Rời bài thi?"
        onClose={cancelLeave}
        footer={
          <>
            <Button disabled={task.busy} onClick={cancelLeave}>
              Làm tiếp
            </Button>
            <Button variant="danger" disabled={task.busy} onClick={() => void discard()}>
              Bỏ bài và rời
            </Button>
          </>
        }
      >
        <Notice error={task.error} />
        <p>Nếu rời bây giờ, các đáp án sẽ bị xóa và bài thi sẽ không xuất hiện trong lịch sử.</p>
      </Modal>
    </Page>
  );
}
