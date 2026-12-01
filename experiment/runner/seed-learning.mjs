import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const base = 'http://127.0.0.1:18081';
const password = process.env.E2E_FIXTURE_PASSWORD;
assert.ok(password && password.length >= 12, 'Cần mật khẩu riêng của môi trường fixture.');
let token;

async function api(path, method = 'GET', value = undefined) {
  const response = await fetch(base + '/api' + path, {
    method, signal: AbortSignal.timeout(10000),
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(value ? { 'Content-Type': 'application/json' } : {}) },
    body: value ? JSON.stringify(value) : undefined,
  });
  if (!response.ok) throw new Error(`${method} ${path} HTTP ${response.status}`);
  const body = await response.text();
  return body ? JSON.parse(body) : undefined;
}

const login = await api('/auth/login', 'POST', { email: 'fixture-admin@example.invalid', password });
assert.equal(login.user.role, 'ADMIN');
token = login.accessToken;

const questions = JSON.parse(await readFile('experiment/runner/learning-fixture.json', 'utf8'));
const signs = JSON.parse(await readFile('data/processed/signs/signs_app.json', 'utf8'));
const sign = signs.find((row) => row.sign_id === 'QCVN 41:2024/BGTVT::P.102');
assert.ok(sign);
const oldSets = await api('/admin/questions/sets');
let set = oldSets.find((row) => row.set_code === 'E2E');
if (!set) {
  set = await api('/admin/questions/sets', 'POST', { releaseCode: 'E2E', releaseTitle: 'Playwright fixture', setCode: 'E2E', setName: 'Bộ đề Playwright' });
}
const setId = set.set_id ?? set.id;
const exam = await api('/exam-rules');
if (!exam.some((row) => row.set_id === setId)) {
  await api('/admin/imports/questions/confirm', 'POST', { questionSetId: setId, rows: questions });
  const bank = (await api('/admin/questions')).filter((row) => row.externalId.startsWith(setId + '::') && !row.published);
  if (bank.length) await api('/admin/questions/publication-batch', 'POST', { reviewed: true, published: true, rows: bank.map(({ id, version }) => ({ id, version })) });
  await api('/admin/questions/rules', 'POST', { setId, license: 'A1', validFrom: '2000-01-01', totalQuestions: 3, durationMinutes: 3, minimumCorrect: 2, criticalSlots: 1, failOnCritical: true, quotas: [2, 0, 0, 0, 0, 0] });
}
if (!(await api('/signs')).some((row) => row.data.code === 'P.102')) {
  const rawDocs = await readFile('data/processed/meta/documents.jsonl', 'utf8');
  const rawUnits = await readFile('data/processed/units/units.jsonl', 'utf8');
  const docId = '51_2024_TT_BGTVT';
  const doc = rawDocs.split(/\r?\n/).filter((line) => line.includes(`"${docId}"`)).map(JSON.parse).find((row) => row.doc_id === docId);
  assert.ok(doc);
  const docs = await api('/admin/documents');
  if (!docs.some((row) => row.externalId === docId)) {
    await api('/admin/imports/documents/confirm', 'POST', { rows: [{ ...doc, source: doc.source_url, reviewed: true }] });
  }
  const storedDoc = (await api('/admin/documents')).find((row) => row.externalId === docId);
  if (!storedDoc.published) await api(`/admin/content/${storedDoc.id}/publication`, 'POST', { version: storedDoc.version, published: true });
  const required = new Set([sign.unit_id, sign.unit_id.split('::').slice(0, -1).join('::')]);
  const units = rawUnits.split(/\r?\n/).filter((line) => line.includes(`"${docId}"`)).map(JSON.parse).filter((row) => required.has(row.unit_id));
  assert.equal(units.length, 2);
  const existing = await api(`/admin/units?docId=${docId}`);
  const missing = units.filter((unit) => !existing.some((row) => row.data.unit_id === unit.unit_id));
  if (missing.length) await api('/admin/imports/units/confirm', 'POST', { rows: missing });
  const unpublished = (await api(`/admin/units?docId=${docId}`)).filter((row) => required.has(row.data.unit_id) && !row.published);
  if (unpublished.length) await api('/admin/units/publication-batch', 'POST', { reviewed: true, published: true, rows: unpublished.map(({ id, version }) => ({ id, version })) });
  await api('/admin/imports/signs/confirm', 'POST', { rows: [sign] });
  const record = (await api('/admin/signs')).find((row) => row.data.code === 'P.102' && row.externalId === sign.sign_id);
  assert.ok(record, 'Không tìm được bản nháp P.102 trong môi trường fixture.');
  await api('/admin/signs/publication-batch', 'POST', { reviewed: true, published: true, rows: [{ id: record.id, version: record.version }] });
}
assert.equal((await api(`/questions?questionSetId=${setId}`)).length, questions.length);
assert.ok((await api('/signs')).some((row) => row.data.code === 'P.102'));
console.log('Môi trường cách ly đã có biển P.102, chương 3 câu và quy tắc thi A1.');
