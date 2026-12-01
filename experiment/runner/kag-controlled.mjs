import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';

const host = process.env.E2E_KAG_PROXY_HOST || '127.0.0.1';
const port = Number(process.env.E2E_KAG_CONTROL_PORT || 18887);
const token = process.env.E2E_FIXTURE_KAG_TOKEN;
if (!token || token.length < 43) throw new Error('Cần token riêng của fixture KAG.');
let armed;

function json(response, status, data, headers = {}) {
  if (response.destroyed) return;
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
  response.end(JSON.stringify(data));
}

async function read(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  try {
    if (path.startsWith('/control/')) {
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress)) return json(response, 403, {});
      if (request.method === 'POST' && path === '/control/arm') {
        const { mode } = JSON.parse(await read(request));
        if (mode !== 'late' && mode !== 'unavailable') return json(response, 400, {});
        armed?.release();
        let release;
        const gate = new Promise((done) => { release = done; });
        armed = { mode, release, gate, received: false };
        return json(response, 200, { armed: mode });
      }
      if (request.method === 'POST' && path === '/control/release') {
        if (!armed?.received || armed.mode !== 'late') return json(response, 409, {});
        armed.release();
        return json(response, 200, { released: true });
      }
      if (request.method === 'POST' && path === '/control/reset') {
        armed?.release();
        armed = undefined;
        return json(response, 200, { reset: true });
      }
      if (request.method === 'GET' && path === '/control/status') {
        return json(response, 200, { received: armed?.received ?? false, upstream_status: armed?.upstreamStatus ?? null });
      }
      return json(response, 404, {});
    }

    if (request.headers.authorization !== `Bearer ${token}`) return json(response, 401, {});
    if (path === '/v1/graph/release' && request.method === 'GET') return json(response, 404, {});
    if (path === '/v1/chat/context' && request.method === 'POST') {
      const { message } = JSON.parse(await read(request));
      return json(response, 200, { question: message, clarification: '', summary: '', reply: '', search_queries: [] });
    }
    if (path !== '/v1/query' || request.method !== 'POST') return json(response, 404, {});
    await read(request);
    const active = armed;
    const id = randomUUID();
    if (active && !active.received) active.received = true;
    if (active?.mode === 'unavailable') {
      active.upstreamStatus = 503;
      return json(response, 503, { request_id: id, error: { code: 'NOT_READY', message: 'Dịch vụ thử nghiệm chưa sẵn sàng.', retryable: false }, native_state: null }, { 'x-request-id': id });
    }
    if (active?.mode === 'late') await active.gate;
    if (active) active.upstreamStatus = 200;
    const quote = 'Điều 84. Tổ chức thực hiện';
    const doc_id = '51_2024_TT_BGTVT';
    json(response, 200, { answer: 'Phản hồi đối chứng Playwright. [1]', citations: [{ doc_id,
      unit_id: doc_id + '::QCVN41_2024_BGTVT::D84', sign_id: null, evidence_id: 'a'.repeat(64),
      field: 'text', start: 0, end: [...quote].length, quote }] }, {
      'x-request-id': id, 'x-kag-release-id': request.headers['x-kag-release-id'],
      'x-webapp-snapshot-id': request.headers['x-webapp-snapshot-id'], 'x-kag-as-of': request.headers['x-kag-as-of'],
    });
  } catch { json(response, 502, { error: 'KAG fixture transport unavailable' }); }
}).listen(port, host, () => console.log(`KAG fixture: ${host}:${port}`));
