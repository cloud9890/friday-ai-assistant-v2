/* Unit tests for js/ai-client.js: apiFetch 401 session recovery, SSE error throwing, EOF flush. */
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { apiFetch, runAgent } from '../../js/ai-client.js';

const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
});

function sseBody(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    }
  });
}

test('apiFetch retries once after re-bootstrapping /api/auth/session on 401', async () => {
  const seen = [];
  let apiCalls = 0;
  globalThis.fetch = async (url) => {
    seen.push(url);
    if (url === '/api/auth/session') {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    apiCalls += 1;
    if (apiCalls === 1) return new Response('{"error":"Unauthorized"}', { status: 401 });
    return new Response(JSON.stringify({ ok: true, count: 3 }), { status: 200 });
  };

  const res = await apiFetch('/api/memory');
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, count: 3 });
  assert.deepEqual(seen, ['/api/memory', '/api/auth/session', '/api/memory']);
});

test('runAgent throws when the SSE stream emits a final event with an error field', async () => {
  globalThis.fetch = async () => new Response(
    sseBody([
      'data: {"type":"tool_start","tool":"fetch_system_status"}\n\n',
      'data: {"type":"final","error":"Provider timeout"}\n\n'
    ]),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  );

  await assert.rejects(
    () => runAgent([{ role: 'user', content: 'hi' }], { onEvent: () => {} }),
    /Provider timeout/
  );
});

test('runAgent flushes a final SSE frame at EOF even without a trailing blank line', async () => {
  const events = [];
  globalThis.fetch = async () => new Response(
    sseBody([
      'data: {"type":"delta","text":"All "}\n\n',
      'data: {"type":"final","reply":"All systems nominal, Boss.","actions":[]}'
    ]),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
  );

  const result = await runAgent([{ role: 'user', content: 'status' }], {
    onEvent: (evt) => events.push(evt)
  });
  assert.equal(result.reply, 'All systems nominal, Boss.');
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'delta');
});
