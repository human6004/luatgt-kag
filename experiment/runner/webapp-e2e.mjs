import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const base = process.env.E2E_BASE_URL || 'http://127.0.0.1:8081';
const learningBase = process.env.E2E_LEARNING_BASE_URL || base;
const offlineBase = process.env.E2E_KAG_OFFLINE_BASE_URL;
const output = resolve(process.env.E2E_OUTPUT_DIR || 'experiment/output');
const question = 'Biển P.102 cấm những loại xe nào?';
const groups = { CHAT: 5, SIGN: 3, PRACTICE: 3, EXAM: 4 };
const timeout = Number(process.env.E2E_CHAT_TIMEOUT_MS || 90000);
const byText = (page, s) => page.getByText(s, { exact: true });
const visible = (locator, duration = 10000) => locator.waitFor({ state: 'visible', timeout: duration });
const clean = (s) => String(s ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hashQuestion = (text, choices) => JSON.stringify([clean(text), choices.map(clean)]);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

class Blocked extends Error {}
function requireData(condition, reason) {
  if (!condition) throw new Blocked(reason);
}

let browser;
let session;
let activeBase = base;
const accounts = new Map();
const sessions = new Map();
let setupError;
let seedChat;
let signData;
let practiceData;
let examRules;
const answerKey = new Map();
const draftFiles = ['WebApp/docs/250/questions-draft.json', 'WebApp/docs/600/questions-draft.json'];
for (const name of [...draftFiles, ...(process.env.E2E_ANSWER_KEY ? [process.env.E2E_ANSWER_KEY] : [])]) {
  const rows = JSON.parse(await readFile(name, 'utf8'));
  for (const q of rows) {
    if (q.options && Number.isInteger(q.correctAnswer) && q.correctAnswer >= 0 && q.correctAnswer < q.options.length) {
      const key = hashQuestion(q.text, q.options);
      const existing = answerKey.get(key);
      if (!process.env.E2E_ANSWER_KEY || name !== process.env.E2E_ANSWER_KEY) {
        if (answerKey.has(key) && (!existing || existing.correctAnswer !== q.correctAnswer || existing.critical !== q.critical)) {
          answerKey.set(key, null);
          continue;
        }
      }
      answerKey.set(key, q);
    }
  }
}

async function request(path, { method = 'GET', body, token = session?.accessToken, address = activeBase } = {}) {
  const response = await fetch(new URL(path, address), {
    method, signal: AbortSignal.timeout(15000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  requireData(response.ok, `${method} ${path} trả HTTP ${response.status}.`);
  return response.json();
}

async function authenticate(address) {
  const saved = sessions.get(address);
  if (saved) return saved;
  let runAccount = accounts.get(address);
  if (!runAccount && address === base && process.env.E2E_EMAIL && process.env.E2E_PASSWORD) {
    runAccount = { email: process.env.E2E_EMAIL, password: process.env.E2E_PASSWORD };
    accounts.set(address, runAccount);
  }
  let connected;
  if (runAccount) {
    connected = await request('/api/auth/login', { method: 'POST', body: runAccount, token: null, address });
  } else {
    requireData(process.argv.includes('--register') && new URL(address).hostname === '127.0.0.1', 'Thiếu tài khoản USER thử nghiệm.');
    runAccount = { email: `playwright-${randomUUID()}@example.invalid`, password: randomUUID() };
    connected = await request('/api/auth/register', { method: 'POST', body: { ...runAccount, name: 'Playwright E2E' }, token: null, address });
    accounts.set(address, runAccount);
  }
  requireData(connected.user?.role === 'USER' && connected.accessToken, 'Tài khoản thử nghiệm cần có vai trò USER.');
  sessions.set(address, connected);
  return connected;
}

async function openPage(address = activeBase) {
  const credentials = await authenticate(address);
  requireData(credentials?.user?.role === 'USER' && credentials.accessToken, 'Tài khoản thử nghiệm cần có vai trò USER.');
  const context = await browser.newContext({ baseURL: address, viewport: { width: 1440, height: 960 } });
  await context.addInitScript((token) => sessionStorage.setItem('luatgt-access-token', token), credentials.accessToken);
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.setDefaultNavigationTimeout(15000);
  return { page, context };
}

async function waitUntil(callback, duration = 10000, interval = 100) {
  const until = Date.now() + duration;
  while (Date.now() < until) {
    const value = await callback();
    if (value) return value;
    await sleep(interval);
  }
  throw new Error('Hết thời gian chờ trạng thái mong đợi.');
}

async function sendChat(page, text = question) {
  await page.goto('/chat');
  const response = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/chat/stream' && res.request().method() === 'POST', { timeout });
  await page.getByRole('textbox', { name: 'Câu hỏi luật giao thông' }).fill(text);
  await page.getByRole('button', { name: 'Gửi', exact: true }).click();
  return response;
}

async function savedChat(page, token = session.accessToken, address = activeBase) {
  const conversationId = await waitUntil(() => new URL(page.url()).searchParams.get('c'), 15000);
  return waitUntil(async () => {
    const rows = await request(`/api/chat?selected=${encodeURIComponent(conversationId)}`, { token, address });
    return rows.find((row) => row.conversationId === conversationId && row.question === question && row.state !== 'PROCESSING');
  }, timeout, 1000);
}

async function chatFixture() {
  if (seedChat) return seedChat;
  const history = await request('/api/chat');
  requireData(Array.isArray(history), 'API lịch sử chưa cung cấp danh sách hội thoại.');
  const match = history.flatMap((entry) => entry.messages ?? entry.turns ?? entry.rows ?? [entry]).find((row) =>
    row.question === question && row.state === 'ANSWERED' && row.citations?.length && row.conversationId,
  );
  requireData(match, 'Chưa có hội thoại thử đã lưu với câu trả lời và trích dẫn P.102.');
  return match;
}

async function openChatHistory(page, row) {
  await page.goto('/chat');
  const sidebar = page.getByLabel('Lịch sử câu hỏi');
  const record = sidebar.getByRole('button', { name: row.conversationTitle || row.question, exact: true });
  await record.first().click();
  await visible(byText(page, row.question).last());
  assert.equal(new URL(page.url()).searchParams.get('c'), row.conversationId, 'Hội thoại mở sai ID.');
}

async function setupSigns() {
  signData ??= (await request('/api/signs')).find((r) => (r.data.code || r.externalId) === 'P.102');
  requireData(signData, 'Thư viện thử nghiệm chưa có biển P.102 đã công bố.');
  return signData;
}

async function startPractice(page, needsExplanation = false) {
  if (!practiceData) {
    const sets = await request('/api/question-sets');
    for (const set of sets) {
      const qs = await request(`/api/questions?questionSetId=${encodeURIComponent(set.set_id)}`);
      const chapters = new Map();
      for (const q of qs) {
        const items = chapters.get(q.data.chapter) ?? [];
        items.push(q);
        chapters.set(q.data.chapter, items);
      }
      for (const [chapter, items] of chapters) {
        const q = items[0].data;
        const gold = answerKey.get(hashQuestion(q.text, q.options));
        if (items.length >= 2 && gold && (!needsExplanation || gold.explanation)) {
          practiceData = { set: set.set_id, chapter, q, gold };
          break;
        }
      }
      if (practiceData) break;
    }
  }
  requireData(practiceData, 'Thiếu chương đã công bố có ít nhất hai câu và đáp án đối chiếu.');
  requireData(!needsExplanation || clean(practiceData.gold.explanation), 'Thiếu lời giải thích chuẩn độc lập cho câu luyện tập đã chọn.');
  await page.goto(`/on-thi?set=${encodeURIComponent(practiceData.set)}`);
  await page.getByRole('heading', { name: `Chương ${practiceData.chapter}`, exact: true }).locator('..').getByRole('button', { name: /Bắt đầu học|Tiếp tục học|Ôn tập lại/ }).click();
  const choices = page.getByRole('group', { name: 'Chọn đáp án' }).getByRole('button');
  await visible(choices.first());
  return { ...practiceData, choices };
}

async function startExam(page, needCritical = false) {
  examRules ??= await request('/api/exam-rules');
  const rule = examRules.find((r) => !needCritical || (r.fail_on_critical && r.critical_slots > 0 && r.minimum_correct < r.total_questions));
  requireData(rule, 'Chưa có cấu hình đề thi đã công bố đáp ứng kịch bản.');
  await page.goto(`/exam?rule=${encodeURIComponent(rule.rule_id)}`);
  const response = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/exams' && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Bắt đầu thi', exact: true }).click();
  const started = await response;
  assert.equal(started.ok(), true, `API bắt đầu thi trả HTTP ${started.status()}.`);
  const exam = await started.json();
  await visible(page.getByRole('heading', { name: /Thi thử hạng/ }));
  return { rule, exam };
}

async function answerExam(page, exam, keys, wrong) {
  const chosen = [];
  for (let i = 0; i < exam.questions.length; i++) {
    const q = exam.questions[i];
    const correct = keys[i].correctAnswer;
    const selected = i === wrong ? (correct + 1) % q.options.length : correct;
    const option = page.getByRole('button', { name: new RegExp(`^${selected + 1}\\. ${esc(clean(q.options[selected]))}$`) });
    await option.click();
    await visible(option.and(page.locator('[aria-pressed="true"]')));
    chosen.push(selected);
    if (i + 1 < exam.questions.length) await page.getByRole('button', { name: 'Câu tiếp', exact: true }).click();
  }
  return chosen;
}

async function submitExam(page) {
  await page.getByRole('button', { name: 'Nộp bài', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Nộp bài', exact: true }).click();
}

async function controlled(mode, run) {
  const address = process.env.E2E_CONTROLLED_BASE_URL;
  const control = process.env.E2E_KAG_CONTROL_URL;
  requireData(address && control && new URL(address).origin !== new URL(base).origin, 'Chưa có WebApp cách ly nối tới KAG có thể điều khiển.');
  requireData([address, control].every((url) => ['127.0.0.1', 'localhost'].includes(new URL(url).hostname)), 'Điểm điều khiển ca lỗi phải nằm trên máy thử nghiệm cục bộ.');
  const command = (path, method = 'GET', body = undefined) => request(path, { method, body, address: control, token: null });
  await command('/control/arm', 'POST', { mode });
  const { page, context } = await openPage(address);
  try { return await run(page, command); }
  finally { await context.close(); await command('/control/reset', 'POST', {}).catch(() => {}); }
}

const cases = {
  'CHAT-01': async (page) => {
    const stream = await sendChat(page);
    assert.ok(stream.ok(), `Luồng Chat trả HTTP ${stream.status()}.`);
    await visible(page.getByText(/^Đang (trả lời|tra cứu văn bản)/).first());
    const row = await savedChat(page);
    assert.equal(row?.state, 'ANSWERED', `Trạng thái cuối: ${row?.state ?? 'không nhận được'}.`);
    assert.ok(row.answer.trim(), 'Câu trả lời rỗng.');
    seedChat = row;
    await visible(byText(page, 'Đã trả lời'));
    const displayed = byText(page, 'Đã trả lời').locator('..');
    assert.ok(clean(await displayed.innerText()).includes(clean(row.answer).replace(/\[\d+\]/g, '').trim().split(/[.!?]/)[0].trim()), 'Câu trả lời lưu chưa hiển thị trên giao diện.');
    return 'Lượt chuyển từ đang xử lý sang ANSWERED, câu trả lời hiển thị và có trong lịch sử.';
  },
  'CHAT-02': async (page) => {
    const row = await chatFixture();
    const link = row.citations.find((c) => String(c.sign_id).endsWith('::P.102'));
    requireData(link, 'Hội thoại thử chưa có đoạn trích P.102 để đối chiếu.');
    const source = JSON.parse(await readFile('benchmark/data/benchmark.json', 'utf8'));
    const gold = (Array.isArray(source) ? source : source.questions).flatMap((q) => q.gold_evidence ?? []).find((c) => c.sign_id === link.sign_id && c.field === 'moTa');
    requireData(gold && clean(gold.quote), 'Chưa có đoạn chuẩn P.102 từ bộ dữ liệu benchmark.');
    await openChatHistory(page, row);
    const button = byText(page, 'Đã trả lời').locator('..').getByRole('button', { name: /^\[\d+\]/ }).nth(row.citations.indexOf(link));
    await button.click();
    const panel = page.locator('#legal-citation-panel');
    await visible(panel);
    await visible(panel.getByRole('heading', { name: /51\/2024\/TT-BGTVT|51_2024_TT_BGTVT/ }));
    assert.ok(clean(await panel.locator('blockquote').innerText()).includes(clean(gold.quote)), 'Nguyên văn không khớp đoạn chuẩn P.102.');
    return 'Mở đúng văn bản định danh và đoạn chuẩn P.102.';
  },
  'CHAT-03': async (page) => {
    const row = await chatFixture();
    await openChatHistory(page, row);
    const before = clean(await page.locator('main').innerText());
    let writes = 0;
    page.on('request', (r) => { if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/chat/stream') writes++; });
    await page.reload();
    await visible(byText(page, row.question).last());
    await waitUntil(async () => clean(await page.locator('main').innerText()) === before);
    assert.equal(writes, 0, 'Tải lại tạo yêu cầu Chat mới.');
    return 'Nội dung hội thoại khớp sau tải lại và không phát sinh lượt mới.';
  },
  'CHAT-04': async () => controlled('late', async (page, command) => {
    await sendChat(page);
    await waitUntil(async () => (await command('/control/status')).received);
    await page.getByRole('button', { name: 'Dừng', exact: true }).click();
    await visible(byText(page, 'Đã dừng trả lời'));
    await command('/control/release', 'POST', {});
    await waitUntil(async () => (await command('/control/status')).upstream_status === 200);
    await page.reload();
    await visible(byText(page, 'Đã dừng trả lời'));
    const address = process.env.E2E_CONTROLLED_BASE_URL;
    const row = await savedChat(page, (await authenticate(address)).accessToken, address);
    assert.equal(row.state, 'CANCELLED');
    assert.equal(row.answer, '');
    assert.deepEqual(row.citations, []);
    assert.equal(await byText(page, 'Nguyên văn trích dẫn').count(), 0);
    assert.equal(await byText(page, 'Đã trả lời').count(), 0);
    return 'Lượt vẫn dừng sau khi nhả phản hồi và tải lại, không có nội dung đến muộn.';
  }),
  'CHAT-05': async () => {
    const verify = async (page, address) => {
      await sendChat(page);
      const row = await savedChat(page, (await authenticate(address)).accessToken, address);
      assert.equal(row?.state, 'UNAVAILABLE');
      const status = page.getByRole('status').filter({ hasText: /^(Dịch vụ chưa khả dụng|Trợ lý chưa xử lý xong câu hỏi\.)/ });
      await visible(status);
      assert.equal(clean(await status.innerText()), 'Dịch vụ chưa khả dụng', 'Lượt được lưu UNAVAILABLE nhưng thông báo giao diện khác mong đợi.');
      return 'WebApp hiển thị đúng thông báo dịch vụ chưa khả dụng.';
    };
    if (!offlineBase) return controlled('unavailable', (page) => verify(page, process.env.E2E_CONTROLLED_BASE_URL));
    requireData(offlineBase === 'http://127.0.0.1:18081' && offlineBase !== base, 'Ca mất KAG cần WebApp fixture cục bộ không kết nối KAG.');
    const { page, context } = await openPage(offlineBase);
    try { return await verify(page, offlineBase); }
    finally { await context.close(); }
  },
  'SIGN-01': async (page) => {
    await setupSigns();
    await page.goto('/bien-bao');
    await page.getByRole('textbox', { name: 'Tìm biển báo', exact: true }).fill('P.102');
    await visible(byText(page, 'P.102'));
    return 'Tìm theo mã hiển thị biển P.102.';
  },
  'SIGN-02': async (page) => {
    await setupSigns();
    await page.goto('/bien-bao');
    const input = page.getByRole('textbox', { name: 'Tìm biển báo', exact: true });
    await input.fill('P.102');
    await visible(byText(page, 'P.102'));
    await input.fill('e2e-khong-co-ket-qua-' + randomUUID());
    await visible(byText(page, 'Không tìm thấy biển báo nào'));
    assert.equal(await byText(page, 'P.102').count(), 0);
    return 'Hiển thị thông báo rỗng và bỏ kết quả cũ.';
  },
  'SIGN-03': async (page) => {
    const sign = await setupSigns();
    requireData(clean(sign.data.name) && clean(sign.data.meaning), 'Biển P.102 thiếu tên hoặc mô tả trong dữ liệu thử.');
    await page.goto('/bien-bao?q=P.102');
    await byText(page, 'P.102').click();
    const close = page.getByRole('button', { name: 'Đóng chi tiết biển báo' });
    await visible(close);
    const detail = close.locator('../..');
    await visible(detail.getByRole('heading', { name: sign.data.name, exact: true }));
    await visible(detail.getByText('P.102', { exact: true }));
    assert.ok(clean(await detail.innerText()).includes(clean(sign.data.meaning)), 'Mô tả trên chi tiết không khớp bản ghi công bố.');
    return 'Chi tiết khớp mã, tên và mô tả của bản ghi đã công bố.';
  },
  'PRACTICE-01': async (page) => {
    const { choices, gold } = await startPractice(page);
    const correct = choices.nth(gold.correctAnswer);
    await correct.click();
    await visible(correct.locator('[aria-label="Đáp án đúng"]'));
    return 'Phương án chuẩn được đánh dấu đúng.';
  },
  'PRACTICE-02': async (page) => {
    const { choices, q, gold } = await startPractice(page, true);
    const wrong = choices.nth((gold.correctAnswer + 1) % q.options.length);
    await wrong.click();
    await visible(wrong.locator('[aria-label="Bạn chọn sai"]'));
    await visible(choices.nth(gold.correctAnswer).locator('[aria-label="Đáp án đúng"]'));
    await visible(page.getByRole('status').getByText(gold.explanation, { exact: true }));
    return 'Phương án được đánh dấu sai, đáp án và giải thích khớp dữ liệu chuẩn.';
  },
  'PRACTICE-03': async (page) => {
    const { choices, gold } = await startPractice(page);
    await choices.nth(gold.correctAnswer).click();
    await visible(page.getByText(/^Đã trả lời 1 \/ /));
    await page.getByRole('button', { name: /Câu tiếp theo/ }).click();
    await page.getByRole('button', { name: /Câu trước/ }).click();
    await visible(choices.nth(gold.correctAnswer).locator('[aria-label="Đáp án đúng"]'));
    await visible(page.getByText(/^Đã trả lời 1 \/ /));
    return 'Quay lại thấy kết quả cũ và tổng số câu đã trả lời vẫn là một.';
  },
  'EXAM-01': async (page) => {
    const { rule, exam } = await startExam(page);
    assert.equal(exam.questions.length, rule.total_questions);
    await visible(page.getByText(new RegExp(`^Câu 1/${rule.total_questions} ·`)));
    const timer = page.getByRole('timer', { name: 'Thời gian còn lại' });
    const value = async () => {
      const [m, s] = (await timer.innerText()).split(':').map(Number);
      return m * 60 + s;
    };
    const first = await value();
    assert.ok(first > 0 && first <= rule.duration_minutes * 60);
    await waitUntil(async () => (await value()) < first, 4000);
    return `Bắt đầu bài ${rule.total_questions} câu và đồng hồ đếm ngược.`;
  },
  'EXAM-02': async (page) => runScoredExam(page, false),
  'EXAM-03': async (page) => runScoredExam(page, true),
  'EXAM-04': async (page) => {
    let record = (await request('/api/exams')).find((r) => r.submittedAt);
    if (!record) {
      const rule = (await request('/api/exam-rules'))[0];
      requireData(rule, 'Tài khoản chưa có bài đã nộp và môi trường chưa có quy tắc đề để tạo dữ liệu thử.');
      const exam = await request('/api/exams', { method: 'POST', body: { ruleId: rule.rule_id } });
      await request(`/api/exams/${exam.id}/answers/${exam.questions[0].questionId}`, { method: 'PUT', body: { selected: 0 } });
      await request(`/api/exams/${exam.id}/submit`, { method: 'POST' });
      record = { id: exam.id };
    }
    const saved = await request(`/api/exams/${record.id}`);
    requireData(Object.keys(saved.answers ?? {}).length, 'Bài đã lưu chưa có phương án để đối chiếu.');
    await page.goto('/exam');
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/exams/${record.id}`);
    await page.getByRole('button', { name: 'Xem bài', exact: true }).first().click();
    await response;
    await visible(page.getByRole('heading', { name: saved.passed ? 'Kết quả: Đạt' : 'Kết quả: Không đạt' }));
    await visible(page.getByText(`${saved.license} · ${saved.score}/${saved.questions.length} câu đúng`, { exact: false }));
    const selected = saved.questions.filter((q) => Object.hasOwn(saved.answers, q.questionId));
    assert.deepEqual((await page.getByText('· Bạn chọn', { exact: false }).allTextContents()).map(clean), selected.map((q) => clean(`${saved.answers[q.questionId] + 1}. ${q.options[saved.answers[q.questionId]]}${saved.answers[q.questionId] === q.correctAnswer ? ' · Đáp án đúng' : ''} · Bạn chọn`)));
    return 'Lịch sử mở đúng bài và trả lại điểm, trạng thái, các lựa chọn đã lưu.';
  },
};

async function runScoredExam(page, failCritical) {
  const { rule, exam } = await startExam(page, failCritical);
  const keys = exam.questions.map((q) => answerKey.get(hashQuestion(q.text, q.options)));
  requireData(keys.every(Boolean), `Thiếu đáp án chuẩn cho ${keys.filter((q) => !q).length}/${keys.length} câu đã phát.`);
  const critical = keys.findIndex((q) => q.critical === true);
  requireData(!failCritical || (rule.fail_on_critical && critical >= 0 && keys.length - 1 >= rule.minimum_correct), 'Dữ liệu đã phát không đủ để cô lập lỗi câu điểm liệt.');
  await answerExam(page, exam, keys, failCritical ? critical : -1);
  await submitExam(page);
  await visible(page.getByRole('heading', { name: failCritical ? 'Kết quả: Không đạt' : 'Kết quả: Đạt' }));
  const score = keys.length - Number(failCritical);
  await visible(page.getByText(`${score}/${keys.length} câu đúng`, { exact: false }));
  if (failCritical) await visible(byText(page, 'Có câu điểm liệt trả lời sai hoặc bỏ trống.'));
  return failCritical ? `${score}/${keys.length} vẫn không đạt do sai câu điểm liệt.` : `Đạt với ${score}/${keys.length} câu đúng.`;
}

const startedAt = new Date().toISOString();
const selectedId = process.argv.find((arg) => arg.startsWith('--case='))?.slice(7);
assert.ok(!selectedId || Object.hasOwn(cases, selectedId), 'ID ca kiểm thử không tồn tại.');
try {
  const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
  browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM_PATH || undefined });
  const web = await fetch(base, { signal: AbortSignal.timeout(10000) });
  requireData(web.ok, `WebApp trả HTTP ${web.status}.`);
  session = await authenticate(base);
  requireData(session.user?.role === 'USER', 'Phiên thử nghiệm cần tài khoản USER.');
} catch (error) { setupError = error; }

const results = [];
for (const [id, run] of Object.entries(cases)) {
  if (selectedId && id !== selectedId) continue;
  let context;
  const start = Date.now();
  let status, actual;
  try {
    if (setupError) throw new Blocked(`Không chuẩn bị được môi trường: ${setupError.message}`);
    activeBase = id.startsWith('CHAT-') ? base : learningBase;
    try { session = await authenticate(activeBase); }
    catch (error) { throw new Blocked(`Không chuẩn bị được phiên USER: ${error.message}`); }
    const page = id === 'CHAT-04' || id === 'CHAT-05' ? undefined : await openPage().then((value) => { context = value.context; return value.page; });
    actual = await run(page);
    status = 'Đạt';
  } catch (error) {
    status = error instanceof Blocked ? 'Bị chặn' : 'Không đạt';
    actual = String(error.message).replace(/\x1b\[[0-9;]*m/g, '').split('\n').slice(0, 6).join(' ').replace(/\s+/g, ' ').slice(0, 500);
  } finally { await context?.close(); }
  const comparison = status === 'Đạt' ? `Khớp, ${actual}` : status === 'Không đạt' ? 'Không khớp' : 'Chưa đối chiếu';
  const address = id === 'CHAT-05' && offlineBase ? offlineBase : (id === 'CHAT-04' || id === 'CHAT-05') ? process.env.E2E_CONTROLLED_BASE_URL : activeBase;
  results.push({ id, status, actual, comparison, target: address ? new URL(address).origin : null, duration_ms: Date.now() - start });
  process.stdout.write(`${id} ${status}: ${actual}\n`);
}
await browser?.close();

const passed = results.filter((r) => r.status === 'Đạt').length;
const failed = results.filter((r) => r.status === 'Không đạt').length;
const executed = passed + failed;
const coverage = Object.fromEntries(Object.entries(groups).filter(([group]) => !selectedId || selectedId.startsWith(group + '-')).map(([group, planned]) => [group, {
  executed: results.filter((r) => r.id.startsWith(group + '-') && r.status !== 'Bị chặn').length, planned: selectedId ? 1 : planned,
}]));
const summary = { started_at: startedAt, finished_at: new Date().toISOString(), target: new URL(base).origin, role: 'USER', planned: results.length, executed, passed, failed, blocked: results.length - executed, coverage, results };
await mkdir(output, { recursive: true });
const filename = `webapp-e2e-${startedAt.replace(/[:.]/g, '-')}`;
await writeFile(resolve(output, filename + '.json'), JSON.stringify(summary, null, 2) + '\n', { flag: 'wx' });
const ratio = (n, d) => d ? `${n}/${d} (${(n / d * 100).toFixed(1)}%)` : 'N/A';
const markdown = [
  '# Kiểm thử Playwright cho vai trò User', '',
  `Thời điểm bắt đầu (UTC): ${startedAt}. Môi trường: ${summary.target}.`, '',
  ...(learningBase === base ? [] : [`Biển báo, luyện tập và thi thử dùng môi trường fixture độc lập ${new URL(learningBase).origin}.`, '']),
  `- Tỷ lệ thực thi: ${ratio(executed, results.length)}`, `- Tỷ lệ đạt: ${ratio(passed, executed)}`, `- Số ca bị chặn: ${summary.blocked}`,
  '- Độ phủ theo nhóm: ' + Object.entries(coverage).map(([g, c]) => `${g} ${c.executed}/${c.planned}`).join(', '), '',
  '| ID test case | Kết quả thực tế | So sánh |', '|---|---|---|',
  ...results.map((r) => `| ${r.id} | ${r.status} — ${r.actual.replaceAll('|', '\\|')} | ${r.comparison.replaceAll('|', '\\|')} |`), '',
].join('\n');
await writeFile(resolve(output, filename + '.md'), markdown, { flag: 'wx' });
if (failed || summary.blocked) process.exitCode = 1;
