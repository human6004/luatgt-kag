import { memo, useId, useState, type ReactNode } from "react";
import type { ChatProgress } from "./chat-state";

type Status = ChatProgress["status"] | "stalled";
type Query = { key: string; label: string; terms: string[]; count?: number; status: Status; detail: string };
type Activity =
  | { kind: "step"; key: string; stage: string; status: Status; title: string; detail: string;
      sources: string[]; selected?: number; searches?: number }
  | { kind: "retrieval"; key: string; status: Status; queries: Query[] };

const titles: Record<string, [string, string]> = {
  retrieval: ["Tìm kiếm tri thức", "Đang tìm kiếm tri thức"],
  selection: ["Lựa chọn căn cứ pháp lý", "Đang lựa chọn căn cứ pháp lý"],
  synthesis: ["Xây dựng câu trả lời", "Đang xây dựng câu trả lời"],
  checks: ["Kiểm chứng kết quả", "Đang kiểm chứng kết quả"],
};
// Mirrors the retrieval templates in kag/legal_solver.py; unknown text is shown verbatim.
const queryDetail = /^Truy vấn (\d+)(?: · (.*?))?(?:\. Tìm thấy (\d+) kết quả\.)?$/s;
const selectionDetail = /^Có (\d+) đoạn nguồn được chọn để xem xét\.$/;
const documentNumber = /^\d+\/(?:\d{4}\/|VBHN-)\S+$/i;

function query(step: ChatProgress, status: Status): Query {
  const match = queryDetail.exec(step.detail);
  if (!match) return { key: step.stepId, label: step.detail || step.title, terms: [], status, detail: step.detail };
  const joined = match[2] ?? "";
  const terms = joined.split(", ").filter(Boolean);
  // The server truncates the joined terms at 200 characters, so the last one may be partial.
  if (joined.length >= 200) terms.pop();
  return { key: step.stepId, label: `Truy vấn ${match[1]}`, terms,
    count: match[3] === undefined ? undefined : Number(match[3]), status, detail: step.detail };
}

export function activityTimeline(steps: ChatProgress[], state: string, live: boolean): Activity[] {
  const shown = (status: ChatProgress["status"]): Status =>
    status !== "running" || live ? status
      : state === "CANCELLED" ? "cancelled" : state === "UNAVAILABLE" ? "failed" : "stalled";
  const items: Activity[] = [];
  for (const step of steps) {
    const status = shown(step.status);
    const last = items[items.length - 1];
    if (/^retrieval-\d+$/.test(step.stepId)) {
      // Only consecutive queries form a group; a later stage starts a new round.
      if (last?.kind === "retrieval") last.queries.push(query(step, status));
      else items.push({ kind: "retrieval", key: `group-${step.stepId}`, status, queries: [query(step, status)] });
      continue;
    }
    const selected = step.stage === "selection" ? selectionDetail.exec(step.detail)?.[1] : undefined;
    items.push({
      kind: "step", key: step.stepId, stage: step.stage, status, detail: step.detail,
      title: titles[step.stage]?.[status === "running" ? 1 : 0] ?? step.title,
      sources: step.sources ?? [],
      ...(selected !== undefined ? {
        selected: Number(selected),
        searches: last?.kind === "retrieval" ? last.queries.length : undefined,
      } : {}),
    });
  }
  items.forEach((item, index) => {
    if (item.kind !== "retrieval") return;
    const statuses = item.queries.map(q => q.status);
    item.status = (["failed", "cancelled", "running", "stalled"] as const).find(s => statuses.includes(s))
      // More queries may still arrive until a later stage starts or the turn ends.
      ?? (live && index === items.length - 1 ? "running" : "completed");
  });
  return items;
}

function Collapse({ open, id, children }: { open: boolean; id: string; children: ReactNode }) {
  return (
    <div id={id} className={`activity-collapse grid ${open ? "grid-rows-[1fr] opacity-100 visible" : "grid-rows-[0fr] opacity-0 invisible"}`}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={`h-3.5 w-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-200 ${open ? "rotate-180" : ""}`}
      fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function Toggle({ open, onClick, controls, icon, children }: {
  open: boolean; onClick: () => void; controls: string; icon: ReactNode; children: ReactNode;
}) {
  return (
    <button type="button" aria-expanded={open} aria-controls={controls} onClick={onClick}
      className="-ml-1.5 mt-1.5 inline-flex min-h-7 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-accent-strong hover:bg-selected focus-visible:outline-2 focus-visible:outline-accent-strong">
      {icon}
      {children}
      <Chevron open={open} />
    </button>
  );
}

const searchIcon = (
  <svg viewBox="0 0 24 24" aria-hidden className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
    <path d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4" />
  </svg>
);
const documentIcon = (
  <svg viewBox="0 0 24 24" aria-hidden className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d="M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5" />
  </svg>
);

function Marker({ status }: { status: Status }) {
  return (
    <span aria-hidden className="relative z-10 grid h-4 w-4 place-items-center rounded-full bg-white">
      <span key={status} className="activity-in grid place-items-center">
        {status === "running" ? (
          <span className="activity-pulse relative block h-2 w-2 rounded-full bg-accent" />
        ) : status === "completed" ? (
          <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 text-accent-strong" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
            <path d="m3.5 8.5 3 3 6-7" />
          </svg>
        ) : status === "failed" ? (
          <span className="grid h-3.5 w-3.5 place-items-center rounded-full bg-red-50 text-[10px] font-bold text-red-700">!</span>
        ) : status === "cancelled" ? (
          <span className="block h-2 w-2 rounded-[2px] bg-muted" />
        ) : (
          <span className="block h-2 w-2 rounded-full border border-control" />
        )}
      </span>
    </span>
  );
}

function Chips({ terms }: { terms: string[] }) {
  const [all, setAll] = useState(false);
  const limit = 6;
  if (!terms.length) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Từ khóa tra cứu">
      {(all ? terms : terms.slice(0, limit)).map(term => (
        <li key={term} className="activity-in max-w-full rounded-md border border-line bg-sidebar px-2 py-0.5 text-xs text-navy-light [overflow-wrap:anywhere]">
          {term}
        </li>
      ))}
      {terms.length > limit && (
        <li>
          <button type="button" onClick={() => setAll(!all)}
            className="rounded-md px-1.5 py-0.5 text-xs font-medium text-accent-strong hover:bg-selected focus-visible:outline-2 focus-visible:outline-accent-strong">
            {all ? "Thu gọn" : `+${terms.length - limit} từ khóa`}
          </button>
        </li>
      )}
    </ul>
  );
}

function RetrievalGroup({ item }: { item: Extract<Activity, { kind: "retrieval" }> }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const terms = [...new Set(item.queries.flatMap(q => q.terms))];
  const count = item.queries.length;
  const current = [...item.queries].reverse().find(q => q.status === "running");
  const summary = current
    ? current.terms.length ? `Đang tra cứu quy định liên quan đến ${current.terms.join(", ")}.` : `Đang thực hiện lượt tra cứu thứ ${count}.`
    : item.status === "running" || item.status === "completed" ? `Đã thực hiện ${count} lượt tra cứu liên quan.`
    : `Đã ghi nhận ${count} lượt tra cứu.`;
  return (
    <>
      <p className="mt-0.5 text-[13px] leading-relaxed text-text-secondary">{summary}</p>
      <Chips terms={terms} />
      <Toggle open={open} onClick={() => setOpen(!open)} controls={id} icon={searchIcon}>
        Xem {count} lượt tra cứu
      </Toggle>
      <Collapse open={open} id={id}>
        <ol className="mt-1.5 space-y-1 rounded-lg border border-line/70 bg-white/80 p-2">
          {item.queries.map(q => (
            <li key={q.key} className="activity-in flex items-start gap-2 rounded-md px-1.5 py-1 text-xs">
              <span className="mt-0.5 text-muted">{searchIcon}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-navy">{q.label}</span>
                {q.terms.length > 0 && <span className="block text-text-secondary [overflow-wrap:anywhere]">{q.terms.join(", ")}</span>}
              </span>
              <span className="shrink-0 tabular-nums text-text-secondary">
                {q.count !== undefined ? `${q.count} kết quả`
                  : q.status === "running" ? "Đang tìm…"
                  : q.status === "stalled" ? "Chưa ghi nhận kết quả" : q.status === "cancelled" ? "Đã dừng" : ""}
              </span>
            </li>
          ))}
        </ol>
      </Collapse>
    </>
  );
}

function Statistics({ values }: { values: [number | undefined, string][] }) {
  const shown = values.filter((v): v is [number, string] => v[0] !== undefined);
  if (!shown.length) return null;
  return (
    <dl className="mt-2 flex gap-8">
      {shown.map(([value, label]) => (
        <div key={label} className="flex flex-col-reverse">
          <dt className="text-[11px] text-muted">{label}</dt>
          <dd key={value} className="activity-in text-lg font-semibold leading-tight tabular-nums text-navy">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function IntermediateSources({ sources }: { sources: string[] }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const groups = new Map<string, string[]>();
  for (const source of sources) {
    const split = source.lastIndexOf(" ");
    const number = split > 0 ? source.slice(split + 1) : "";
    const [doc, reference] = documentNumber.test(number)
      ? [number, source.slice(0, split).replace(/\s*·$/, "")] : ["", source];
    groups.set(doc, [...(groups.get(doc) ?? []), ...(reference ? [reference] : [])]);
  }
  return (
    <>
      <Toggle open={open} onClick={() => setOpen(!open)} controls={id} icon={documentIcon}>
        Xem nguồn trung gian
      </Toggle>
      <Collapse open={open} id={id}>
        <div className="mt-1.5 rounded-lg border border-line/70 bg-white/80 p-2.5 text-xs">
          <p className="mb-2 text-[11px] text-muted">Đoạn nguồn được chọn để xem xét, chưa phải trích dẫn cuối cùng.</p>
          <ul className="space-y-2">
            {[...groups].map(([doc, references]) => (
              <li key={doc || "other"} className="flex items-start gap-2">
                <span className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-md bg-sidebar text-accent-strong">{documentIcon}</span>
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {doc && <span className="block font-medium text-navy">{doc}</span>}
                  <span className="block text-text-secondary">{references.join(" · ")}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Collapse>
    </>
  );
}

function StepBody({ item }: { item: Extract<Activity, { kind: "step" }> }) {
  if (item.selected !== undefined && item.status === "completed") {
    return (
      <>
        <p className="mt-0.5 text-[13px] leading-relaxed text-text-secondary">
          {item.selected ? "Đã lựa chọn các đoạn nguồn phù hợp để xem xét và tổng hợp." : "Không có đoạn nguồn phù hợp để tổng hợp."}
        </p>
        {item.selected > 0 && <Statistics values={[[item.selected, "Đoạn nguồn"], [item.searches, "Lượt tra cứu"]]} />}
        {item.sources.length > 0 && <IntermediateSources sources={item.sources} />}
      </>
    );
  }
  return (
    <>
      {item.detail && <p className="mt-0.5 text-[13px] leading-relaxed text-text-secondary [overflow-wrap:anywhere]">{item.detail}</p>}
      {item.sources.length > 0 && <IntermediateSources sources={item.sources} />}
    </>
  );
}

function ActivityTimeline({ steps, state, live }: { steps: ChatProgress[]; state: string; live: boolean }) {
  const id = useId();
  const [choice, setChoice] = useState<{ state: string; open: boolean }>();
  // Each new turn state resets the user's choice once: open while processing, collapsed when finished.
  const open = choice?.state === state ? choice.open : state === "PROCESSING";
  const items = activityTimeline(steps, state, live);
  const active = [...items].reverse().find(item => item.status === "running");
  const activeTitle = active && (active.kind === "retrieval" ? titles.retrieval[1] : active.title);
  const running = state === "PROCESSING" && live;
  const heading = running ? (open || !activeTitle ? "Đang phân tích và tra cứu" : `${activeTitle}…`)
    : ["ANSWERED", "CLARIFY", "KAG_ABSTAINED"].includes(state) ? "Đã hoàn thành phân tích và tra cứu"
    : state === "CANCELLED" ? "Đã dừng xử lý"
    : state === "UNAVAILABLE" ? "Tra cứu bị gián đoạn" : "Quá trình phân tích và tra cứu";
  const icon = running ? <span className="block h-3.5 w-3.5 rounded-full border-[1.5px] border-accent/30 border-t-accent-strong motion-safe:animate-spin" />
    : state === "CANCELLED" ? <span className="block h-2.5 w-2.5 rounded-[2px] bg-muted" />
    : state === "UNAVAILABLE" ? <span className="grid h-3.5 w-3.5 place-items-center rounded-full bg-red-50 text-[10px] font-bold text-red-700">!</span>
    : state === "PROCESSING" ? <span className="block h-2.5 w-2.5 rounded-full border border-control" />
    : <Marker status="completed" />;
  const announce = live && active ? `${active.kind === "retrieval" ? titles.retrieval[1] : active.title}.` : "";
  return (
    <section className="mb-4 text-sm" aria-label="Quá trình phân tích và tra cứu">
      <h3>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setChoice({ state, open: !open })}
          className="-ml-2 flex min-h-9 max-w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[13px] font-medium text-text-secondary hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-strong">
          <span aria-hidden className="grid h-4 w-4 shrink-0 place-items-center">{icon}</span>
          <span className={`min-w-0 ${running && !open ? "activity-shimmer" : ""}`}>{heading}</span>
          <Chevron open={open} />
        </button>
      </h3>
      <span role="status" aria-atomic="true" className="sr-only">{announce}</span>
      <Collapse open={open} id={id}>
        <ol className="pt-2">
          {items.map((item, index) => {
            const current = item.status === "running";
            return (
              <li key={item.key} className={`${live ? "activity-in" : ""} relative flex gap-3 pb-4 last:pb-1`}>
                {index < items.length - 1 && <span aria-hidden className="absolute bottom-0 left-2 top-5 w-px -translate-x-1/2 bg-line" />}
                <span className="pt-0.5"><Marker status={item.status} /></span>
                <div className={`-my-1.5 min-w-0 flex-1 rounded-lg px-2.5 py-1.5 motion-safe:transition-colors motion-safe:duration-300 ${current ? "bg-sidebar" : ""}`}>
                  <p className={`[overflow-wrap:anywhere] ${current ? "font-medium" : "text-navy"}`}>
                    <span className={current ? "activity-shimmer" : ""}>
                      {item.kind === "retrieval" ? titles.retrieval[current ? 1 : 0] : item.title}{current && "…"}
                    </span>
                    {item.status === "cancelled" && <span className="ml-2 text-xs text-muted">Đã dừng</span>}
                    {item.status === "failed" && <span className="ml-2 text-xs text-red-700">Bị gián đoạn</span>}
                    {item.status === "stalled" && <span className="ml-2 text-xs text-muted">Chưa ghi nhận kết quả</span>}
                  </p>
                  {item.kind === "retrieval" ? <RetrievalGroup item={item} /> : <StepBody item={item} />}
                </div>
              </li>
            );
          })}
        </ol>
      </Collapse>
    </section>
  );
}

export default memo(ActivityTimeline);
