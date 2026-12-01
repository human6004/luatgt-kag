import assert from "node:assert/strict";
import { test } from "node:test";
import { activityTimeline, describe, sourceGroups } from "../src/pages/shared/activity-model.ts";

let sequence = 0;
const step = (stepId, stage, status, detail, sources) => ({
  schemaVersion: 1, requestId: "turn", messageId: "turn", sequence: ++sequence,
  stepId, stage, status, title: "Server title", detail, ...(sources ? { sources } : {}),
});
const finished = [
  step("context", "context", "completed", "Đã chuẩn bị 2 truy vấn từ câu hỏi và ngữ cảnh."),
  step("retrieval-1", "retrieval", "completed", "Truy vấn 1 · xe mô tô. Tìm thấy 48 kết quả."),
  step("retrieval-2", "retrieval", "completed", "Truy vấn 2 · xe mô tô. Tìm thấy 47 kết quả."),
  step("retrieval-3", "retrieval", "completed", "Truy vấn 3 · xe máy. Tìm thấy 34 kết quả."),
  step("selection", "selection", "completed", "Có 18 đoạn nguồn được chọn để xem xét.",
    ["Điều 7 khoản 7 điểm c 168/2024/NĐ-CP", "Điều 7 khoản 1 168/2024/NĐ-CP", "Điều 5 36/2024/QH15"]),
  step("synthesis", "synthesis", "completed", "Đã nhận kết quả tổng hợp để kiểm tra."),
  step("checks", "checks", "completed", "Đã đối chiếu 4 trích dẫn với nguồn."),
];

test("retrieval group keeps every real query, including repeated terms and their own counts", () => {
  const [, group] = activityTimeline(finished, "ANSWERED", false);
  assert.equal(group.kind, "retrieval");
  assert.equal(group.status, "completed");
  assert.deepEqual(group.queries.map(q => [q.index, q.text, q.count]),
    [[1, "xe mô tô", 48], [2, "xe mô tô", 47], [3, "xe máy", 34]]);
});

test("counts appear once: queries in retrieval, sources in selection, none in later steps", () => {
  const items = activityTimeline(finished, "ANSWERED", false);
  const selection = items.find(item => item.kind === "step" && item.stage === "selection");
  assert.equal(selection.selected, 18);
  assert.equal("searches" in selection, false);
  const context = items[0];
  assert.equal(context.title, "Hiểu câu hỏi");
  assert.doesNotMatch(context.detail, /\d/);
  assert.equal(items.find(item => item.stage === "synthesis").detail, "Đã tổng hợp nội dung từ các đoạn nguồn đã chọn.");
  assert.equal(items.at(-1).detail, "Đã đối chiếu 4 trích dẫn với nguồn.");
  assert.doesNotMatch(describe("Đang tổng hợp câu trả lời từ 18 đoạn nguồn."), /\d/);
});

test("understood question is only attached to a completed context step and unknown text stays verbatim", () => {
  const [context] = activityTimeline(finished, "ANSWERED", false, "Mức phạt xe máy vượt đèn vàng?");
  assert.equal(context.understood, "Mức phạt xe máy vượt đèn vàng?");
  const [running] = activityTimeline([step("context", "context", "running", "Đang đọc câu hỏi.")], "PROCESSING", true, "x");
  assert.equal(running.understood, undefined);
  assert.equal(running.title, "Đang phân tích câu hỏi");
  assert.equal(describe("Một mô tả mới từ máy chủ."), "Một mô tả mới từ máy chủ.");
});

test("live state drives running status; a finished or stopped turn never keeps a running step", () => {
  const partial = [finished[0], step("retrieval-1", "retrieval", "completed", "Truy vấn 1 · xe mô tô. Tìm thấy 48 kết quả."),
    step("retrieval-2", "retrieval", "running", "Truy vấn 2 · xe mô tô")];
  const live = activityTimeline(partial, "PROCESSING", true);
  assert.equal(live[1].status, "running");
  assert.equal(live[1].queries[1].count, undefined);
  const stopped = activityTimeline(partial, "CANCELLED", false);
  assert.equal(stopped[1].status, "cancelled");
  assert.equal(activityTimeline(partial, "UNAVAILABLE", false)[1].status, "failed");
  assert.equal(activityTimeline(partial, "PROCESSING", false)[1].status, "stalled");
});

test("queries without recognised terms and truncated term lists stay honest", () => {
  const long = Array.from({ length: 40 }, (_, i) => `từ khóa ${i}`).join(", ").slice(0, 200);
  const [group] = activityTimeline([step("retrieval-1", "retrieval", "completed", "Truy vấn 1. Tìm thấy 5 kết quả."),
    step("retrieval-2", "retrieval", "completed", `Truy vấn 2 · ${long}`)], "ANSWERED", false);
  assert.equal(group.queries[0].text, "Lượt tra cứu 1");
  assert.deepEqual(group.queries[0].terms, []);
  assert.ok(group.queries[1].terms.every(term => long.includes(term) && /^từ khóa \d+$/.test(term)));
});

test("intermediate sources group by document number without dropping references", () => {
  assert.deepEqual(sourceGroups(finished[4].sources), [
    { doc: "168/2024/NĐ-CP", references: ["Điều 7 khoản 7 điểm c", "Điều 7 khoản 1"] },
    { doc: "36/2024/QH15", references: ["Điều 5"] },
  ]);
  assert.deepEqual(sourceGroups(["Điều 3 · 11/VBHN-VPQH", "Nguồn khác"]), [
    { doc: "11/VBHN-VPQH", references: ["Điều 3"] },
    { doc: "", references: ["Nguồn khác"] },
  ]);
});
