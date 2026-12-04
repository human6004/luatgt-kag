import { memo, useId, useState, type ReactNode } from "react";
import type { ChatProgress } from "./chat-state";
import { activityTimeline, sourceGroups, stageTitles, type Activity, type Status } from "./activity-model";

function Collapse({ open, id, children }: { open: boolean; id: string; children: ReactNode }) {
  return (
    <div id={id} className={`activity-collapse grid ${open ? "grid-rows-[1fr] opacity-100 visible" : "grid-rows-[0fr] opacity-0 invisible"}`}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

// Lucide-style outlines: one size and stroke so stage icons read as a set.
function Glyph({ paths, className = "h-3.5 w-3.5" }: { paths: ReactNode; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={`shrink-0 ${className}`} fill="none" stroke="currentColor"
      strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
      {paths}
    </svg>
  );
}

const glyphs = {
  context: <><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2" /><path d="M7 8h8M7 12h10M7 16h6" /></>,
  retrieval: <><circle cx="11" cy="11" r="7" /><path d="m20 20-3.8-3.8" /></>,
  selection: <><path d="M12 7v14" /><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" /></>,
  synthesis: <><path d="m18 5-2.4-2.4A2 2 0 0 0 14.2 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2" /><path d="M21.4 12.6a1 1 0 0 0-3-3l-4 4a2 2 0 0 0-.5.9l-.8 2.8a.5.5 0 0 0 .6.6l2.9-.8a2 2 0 0 0 .8-.5zM8 18h1" /></>,
  checks: <><path d="M20 13c0 5-3.5 7.5-7.7 9a1 1 0 0 1-.6 0C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.2-2.7a1.2 1.2 0 0 1 1.6 0C14.5 3.8 17 5 19 5a1 1 0 0 1 1 1z" /><path d="m9 12 2 2 4-4" /></>,
  alert: <><circle cx="12" cy="12" r="9" /><path d="M12 8v4M12 16h.01" /></>,
  stop: <><circle cx="12" cy="12" r="9" /><rect x="9" y="9" width="6" height="6" rx="1" /></>,
  check: <path d="M20 6 9 17l-5-5" />,
  sparkles: <><path d="M9.9 15.5a2 2 0 0 0-1.4-1.4l-6.1-1.6a.5.5 0 0 1 0-1l6.1-1.6a2 2 0 0 0 1.4-1.4l1.6-6.1a.5.5 0 0 1 1 0l1.6 6.1a2 2 0 0 0 1.4 1.4l6.1 1.6a.5.5 0 0 1 0 1l-6.1 1.6a2 2 0 0 0-1.4 1.4l-1.6 6.1a.5.5 0 0 1-1 0z" /><path d="M20 3v4M22 5h-4" /></>,
  document: <><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z" /><path d="M14 2v4a2 2 0 0 0 2 2h4M10 13h6M10 17h6" /></>,
  dot: <circle cx="12" cy="12" r="3" />,
};

function Chevron({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={`h-3.5 w-3.5 shrink-0 motion-safe:transition-transform motion-safe:duration-200 ${open ? "rotate-180" : ""}`}
      fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

function Toggle({ open, onClick, controls, icon, children }: {
  open: boolean; onClick: () => void; controls: string; icon?: ReactNode; children: ReactNode;
}) {
  return (
    <button type="button" aria-expanded={open} aria-controls={controls} onClick={onClick}
      className="-ml-1.5 mt-1 inline-flex min-h-6 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-accent-strong hover:bg-selected focus-visible:outline-2 focus-visible:outline-accent-strong">
      {icon}
      {children}
      <Chevron open={open} />
    </button>
  );
}

function More({ hidden, open, onClick, noun }: { hidden: number; open: boolean; onClick: () => void; noun: string }) {
  if (hidden <= 0) return null;
  return (
    <button type="button" onClick={onClick}
      className="mt-0.5 rounded-md px-1.5 py-0.5 text-[11.5px] font-medium text-accent-strong hover:bg-selected focus-visible:outline-2 focus-visible:outline-accent-strong">
      {open ? "Thu gọn" : `Xem thêm ${hidden} ${noun}`}
    </button>
  );
}

function Marker({ stage, status, live }: { stage: string; status: Status; live: boolean }) {
  const tone = status === "running" ? "border-accent bg-selected text-accent-strong"
    : status === "completed" ? "border-line bg-sidebar text-accent-strong"
    : status === "failed" ? "border-red-200 bg-red-50 text-red-700"
    : status === "cancelled" ? "border-control/60 bg-hover text-muted"
    : "border-dashed border-control bg-white text-muted";
  const glyph = status === "failed" ? glyphs.alert : status === "cancelled" ? glyphs.stop
    : glyphs[stage as keyof typeof glyphs] ?? glyphs.dot;
  return (
    <span aria-hidden className={`relative z-10 grid h-[22px] w-[22px] shrink-0 place-items-center rounded-full border motion-safe:transition-colors motion-safe:duration-300 ${tone} ${status === "running" ? "activity-ring" : ""}`}>
      <span key={status} className={`grid place-items-center ${live ? "activity-pop" : ""}`}>
        <Glyph paths={glyph} className="h-3 w-3" />
      </span>
    </span>
  );
}

function Description({ children }: { children: ReactNode }) {
  return <p className="mt-[3px] text-[12.5px] leading-[1.5] text-text-secondary [overflow-wrap:anywhere]">{children}</p>;
}

function Chips({ terms, live }: { terms: string[]; live: boolean }) {
  const [all, setAll] = useState(false);
  const limit = 6;
  if (!terms.length) return null;
  return (
    <ul className="mt-1.5 flex flex-wrap gap-1.5" aria-label="Từ khóa tra cứu">
      {(all ? terms : terms.slice(0, limit)).map((term, index) => (
        <li key={term} style={live ? { animationDelay: `${index * 50}ms` } : undefined}
          className={`${live ? "activity-pop" : ""} max-w-full rounded-full border border-accent/20 bg-sidebar px-2 py-px text-[11.5px] leading-[18px] text-navy-light [overflow-wrap:anywhere]`}>
          {term}
        </li>
      ))}
      {terms.length > limit && (
        <li>
          <button type="button" onClick={() => setAll(!all)} aria-label={all ? "Thu gọn từ khóa" : `Xem thêm ${terms.length - limit} từ khóa`}
            className="rounded-full px-1.5 py-px text-[11.5px] font-medium leading-[18px] text-accent-strong hover:bg-selected focus-visible:outline-2 focus-visible:outline-accent-strong">
            {all ? "Thu gọn" : `+${terms.length - limit}`}
          </button>
        </li>
      )}
    </ul>
  );
}

function RetrievalGroup({ item, live }: { item: Extract<Activity, { kind: "retrieval" }>; live: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const limit = 5;
  const terms = [...new Set(item.queries.flatMap(q => q.terms))];
  const count = item.queries.length;
  const current = item.queries.map(q => q.status).lastIndexOf("running");
  return (
    <>
      {current >= 0 && <Description>Đang thực hiện lượt tra cứu thứ {current + 1}…</Description>}
      <Chips terms={terms} live={live} />
      <Toggle open={open} onClick={() => setOpen(!open)} controls={id} icon={<Glyph paths={glyphs.retrieval} className="h-3 w-3" />}>
        Xem {count} lượt tra cứu
      </Toggle>
      <Collapse open={open} id={id}>
        <ol className="mt-1 divide-y divide-line/70 rounded-lg bg-hover/80 px-2.5" aria-label="Các lượt tra cứu">
          {(all ? item.queries : item.queries.slice(0, limit)).map(q => (
            <li key={q.key} className={`${live ? "activity-in" : ""} flex items-start gap-2 py-1.5 text-xs`}>
              <span className="mt-[3px] text-muted"><Glyph paths={glyphs.retrieval} className="h-3 w-3" /></span>
              <span className="min-w-0 flex-1 leading-[1.45] text-navy [overflow-wrap:anywhere]">{q.text}</span>
              <span key={q.count ?? q.status} className={`${live ? "activity-pop" : ""} shrink-0 pt-px text-[11.5px] tabular-nums text-text-secondary`}>
                {q.count !== undefined ? `${q.count} kết quả`
                  : q.status === "running" ? <span className="activity-shimmer">Đang tìm…</span>
                  : q.status === "stalled" ? "Chưa có kết quả" : q.status === "cancelled" ? "Đã dừng"
                  : q.status === "failed" ? "Bị gián đoạn" : ""}
              </span>
            </li>
          ))}
        </ol>
        <More hidden={count - limit} open={all} onClick={() => setAll(!all)} noun="lượt" />
      </Collapse>
    </>
  );
}

function IntermediateSources({ sources }: { sources: string[] }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const limit = 3;
  const groups = sourceGroups(sources);
  return (
    <>
      <Toggle open={open} onClick={() => setOpen(!open)} controls={id} icon={<Glyph paths={glyphs.document} className="h-3 w-3" />}>
        Xem nguồn trung gian
      </Toggle>
      <Collapse open={open} id={id}>
        <div className="mt-1 rounded-lg bg-hover/80 px-2.5 py-2 text-xs">
          <p className="text-[11px] leading-snug text-muted">Đoạn nguồn được xem xét trong quá trình tra cứu, chưa phải trích dẫn chính thức của câu trả lời.</p>
          <ul className="mt-1.5 space-y-1.5">
            {(all ? groups : groups.slice(0, limit)).map(({ doc, references }) => (
              <li key={doc || "other"} className="flex items-start gap-2">
                <span className="mt-[2px] text-accent-strong"><Glyph paths={glyphs.document} className="h-3 w-3" /></span>
                <span className="min-w-0 leading-[1.45] [overflow-wrap:anywhere]">
                  {doc && <span className="font-medium text-navy">{doc}</span>}
                  {references.length > 0 && <span className="block text-[11.5px] text-text-secondary">{references.join(" · ")}</span>}
                </span>
              </li>
            ))}
          </ul>
          <More hidden={groups.length - limit} open={all} onClick={() => setAll(!all)} noun="văn bản" />
        </div>
      </Collapse>
    </>
  );
}

function StepBody({ item }: { item: Extract<Activity, { kind: "step" }> }) {
  return (
    <>
      {item.understood ? (
        <Description>Câu hỏi được hiểu là: <span className="text-navy-light">“{item.understood}”</span></Description>
      ) : item.selected !== undefined ? (
        <Description>
          {item.selected
            ? <><span className="font-semibold text-accent-strong tabular-nums">{item.selected}</span> đoạn nguồn được lựa chọn</>
            : "Không có đoạn nguồn phù hợp để tổng hợp."}
        </Description>
      ) : item.detail && <Description>{item.detail}</Description>}
      {item.sources.length > 0 && <IntermediateSources sources={item.sources} />}
    </>
  );
}

const badges: Partial<Record<Status, [string, string]>> = {
  cancelled: ["Đã dừng", "text-muted"],
  failed: ["Bị gián đoạn", "text-red-700"],
  stalled: ["Chưa có kết quả", "text-muted"],
};

function ActivityTimeline({ steps, state, live, understood, streaming = false }: {
  steps: ChatProgress[]; state: string; live: boolean; understood?: string; streaming?: boolean;
}) {
  const id = useId();
  const [choice, setChoice] = useState<{ phase: string; open: boolean }>();
  const phase = state === "PROCESSING" && streaming ? "STREAMING" : state;
  // Each new phase resets the user's choice once: open while analyzing/retrieving, collapsed once streaming or finished.
  const open = choice?.phase === phase ? choice.open : state === "PROCESSING" && !streaming;
  const items = activityTimeline(steps, state, live, understood);
  const hasLookup = items.some((item) =>
    item.kind === "retrieval" || (item.kind === "step" && ["selection", "synthesis", "checks"].includes(item.stage)),
  );
  const active = [...items].reverse().find(item => item.status === "running");
  const activeTitle = active && (active.kind === "retrieval" ? stageTitles.retrieval[1] : active.title);
  const running = state === "PROCESSING" && live;
  const heading = running
    ? (streaming
        ? (hasLookup ? "Đang tổng hợp và kiểm chứng…" : "Đã phân tích câu hỏi")
        : (open || !activeTitle ? (hasLookup ? "Đang phân tích và tra cứu" : "Đang phân tích câu hỏi") : `${activeTitle}…`))
    : ["ANSWERED", "CLARIFY", "KAG_ABSTAINED"].includes(state)
      ? (hasLookup ? "Đã hoàn thành phân tích và tra cứu" : "Đã hoàn thành xử lý")
    : state === "CANCELLED" ? "Đã dừng xử lý"
    : state === "UNAVAILABLE" ? "Tra cứu bị gián đoạn" : "Quá trình phân tích và tra cứu";
  const icon = running ? (streaming && !hasLookup
      ? <span className="text-accent-strong"><Glyph paths={glyphs.check} /></span>
      : open
      ? <span className="activity-twinkle grid text-accent-strong"><Glyph paths={glyphs.sparkles} /></span>
      : <span className="block h-3.5 w-3.5 rounded-full border-[1.5px] border-accent/30 border-t-accent-strong motion-safe:animate-spin" />)
    : state === "CANCELLED" ? <span className="text-muted"><Glyph paths={glyphs.stop} /></span>
    : state === "UNAVAILABLE" ? <span className="text-red-700"><Glyph paths={glyphs.alert} /></span>
    : state === "PROCESSING" ? <span className="block h-2.5 w-2.5 rounded-full border border-control" />
    : <span className="text-accent-strong"><Glyph paths={glyphs.check} /></span>;
  const announce = live && activeTitle ? `${activeTitle}.` : "";
  return (
    <section className="mb-4" aria-label="Quá trình phân tích và tra cứu">
      <h3>
        <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setChoice({ phase, open: !open })}
          className="-ml-2 flex min-h-8 max-w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-[13.5px] font-medium text-navy-light hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent-strong">
          <span aria-hidden className="grid h-4 w-4 shrink-0 place-items-center">{icon}</span>
          <span key={running && !open && !(streaming && !hasLookup) ? heading : "heading"} className={`min-w-0 ${running && !open && !(streaming && !hasLookup) ? "activity-shimmer activity-in" : ""}`}>{heading}</span>
          <Chevron open={open} />
        </button>
      </h3>
      <span role="status" aria-atomic="true" className="sr-only">{announce}</span>
      <Collapse open={open} id={id}>
        <ol className="pt-1.5">
          {items.map((item, index) => {
            const current = item.status === "running";
            const stage = item.kind === "retrieval" ? "retrieval" : item.stage;
            const title = item.kind === "retrieval" ? stageTitles.retrieval[current ? 1 : 0] : item.title;
            const badge = badges[item.status];
            return (
              <li key={item.key} className={`${live ? "activity-in" : ""} relative flex gap-2.5 pb-3.5 last:pb-0.5`}>
                {index < items.length - 1 && (
                  <span aria-hidden className={`${live ? "activity-line" : ""} absolute bottom-0 left-[11px] top-[26px] w-px -translate-x-1/2 ${item.status === "completed" ? "bg-accent/35" : "bg-line"}`} />
                )}
                <Marker stage={stage} status={item.status} live={live} />
                <div className="min-w-0 flex-1 pt-[2px]">
                  <p className="text-[13.5px] font-medium leading-[18px] text-navy [overflow-wrap:anywhere]">
                    <span className={current ? "activity-shimmer" : ""}>{title}{current && "…"}</span>
                    {badge && <span className={`ml-2 text-[11.5px] font-normal ${badge[1]}`}>{badge[0]}</span>}
                  </p>
                  {item.kind === "retrieval" ? <RetrievalGroup item={item} live={live} /> : <StepBody item={item} />}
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
