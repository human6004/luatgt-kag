import type { ChatProgress } from "./chat-state.ts";

export type Status = ChatProgress["status"] | "stalled";
export type Query = { key: string; index?: number; terms: string[]; text: string; count?: number; status: Status };
export type Activity =
  | { kind: "step"; key: string; stage: string; status: Status; title: string; detail: string;
      sources: string[]; selected?: number; understood?: string }
  | { kind: "retrieval"; key: string; status: Status; queries: Query[] };

export const stageTitles: Record<string, [string, string]> = {
  context: ["Hiểu câu hỏi", "Đang phân tích câu hỏi"],
  retrieval: ["Tìm kiếm tri thức", "Đang tìm kiếm tri thức"],
  selection: ["Lựa chọn căn cứ pháp lý", "Đang lựa chọn căn cứ pháp lý"],
  synthesis: ["Tổng hợp câu trả lời", "Đang tổng hợp câu trả lời"],
  checks: ["Kiểm chứng kết quả", "Đang kiểm chứng kết quả"],
};

// Mirrors the templates in ChatService.java, kag/legal_solver.py and kag/http_api/app.py;
// unknown text is shown verbatim. Counts stay only where they belong (queries, selected sources).
const queryDetail = /^Truy vấn (\d+)(?: · (.*?))?(?:\. Tìm thấy (\d+) kết quả\.)?$/s;
const selectionDetail = /^Có (\d+) đoạn nguồn được chọn để xem xét\.$/;
const rewrites: [RegExp, string][] = [
  [/^Đã chuẩn bị \d+ truy vấn từ câu hỏi và ngữ cảnh\.$/, "Đã xác định nội dung cần tra cứu từ câu hỏi và ngữ cảnh hội thoại."],
  [/^Đang tổng hợp câu trả lời từ \d+ đoạn nguồn\.$/, "Đang soạn câu trả lời từ các đoạn nguồn đã chọn."],
  [/^Đã nhận kết quả tổng hợp để kiểm tra\.$/, "Đã tổng hợp nội dung từ các đoạn nguồn đã chọn."],
  [/^Đang đối chiếu kết quả với bộ nguồn đang phục vụ\.$/, "Đang đối chiếu trích dẫn với văn bản nguồn."],
];

export function describe(detail: string) {
  const rule = rewrites.find(([pattern]) => pattern.test(detail));
  return rule ? rule[1] : detail;
}

function query(step: ChatProgress, status: Status): Query {
  const match = queryDetail.exec(step.detail);
  if (!match) return { key: step.stepId, terms: [], text: step.detail || step.title, status };
  const joined = match[2] ?? "";
  const terms = joined.split(", ").filter(Boolean);
  // The server truncates the joined terms at 200 characters, so the last one may be partial.
  if (joined.length >= 200) terms.pop();
  const index = Number(match[1]);
  return { key: step.stepId, index, terms, text: terms.length ? terms.join(", ") : `Lượt tra cứu ${index}`,
    count: match[3] === undefined ? undefined : Number(match[3]), status };
}

export function activityTimeline(steps: ChatProgress[], state: string, live: boolean, understood?: string): Activity[] {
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
    const selected = step.stage === "selection" && status === "completed" ? selectionDetail.exec(step.detail)?.[1] : undefined;
    items.push({
      kind: "step", key: step.stepId, stage: step.stage, status, detail: describe(step.detail),
      title: stageTitles[step.stage]?.[status === "running" ? 1 : 0] ?? step.title,
      sources: step.sources ?? [],
      ...(selected !== undefined ? { selected: Number(selected) } : {}),
      ...(step.stage === "context" && status === "completed" && understood?.trim() ? { understood: understood.trim() } : {}),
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

const documentNumber = /^\d+\/(?:\d{4}\/|VBHN-)\S+$/i;

/** Groups "Điều 7 khoản 1 168/2024/NĐ-CP" labels by document number, keeping every reference. */
export function sourceGroups(sources: string[]) {
  const groups = new Map<string, string[]>();
  for (const source of sources) {
    const split = source.lastIndexOf(" ");
    const number = split > 0 ? source.slice(split + 1) : source;
    const [doc, reference] = documentNumber.test(number)
      ? [number, split > 0 ? source.slice(0, split).replace(/\s*·$/, "") : ""] : ["", source];
    groups.set(doc, [...(groups.get(doc) ?? []), ...(reference ? [reference] : [])]);
  }
  return [...groups].map(([doc, references]) => ({ doc, references }));
}
