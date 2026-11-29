/* Regression tests for server/lib/providers.js: abort handling, breaker, Ollama options, SSE flush & onReset. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createChat } from '../../server/lib/providers.js';

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    }
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

test('caller abort stops immediately without falling back to Ollama or tripping the circuit breaker', async () => {
  const calls = [];
  let firstCall = true;
  const fetchImpl = async (url, init) => {
    calls.push(url);
    if (firstCall) {
      firstCall = false;
      return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('fetch failed');
          err.name = 'AbortError';
          reject(err);
        }, { once: true });
      });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'Still healthy!' } }]
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const chat = createChat({
    OPENROUTER_API_KEY: 'sk-test-or',
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434'
  }, { fetchImpl });

  const ctrl = new AbortController();
  const pending = chat({ messages: [{ role: 'user', content: 'hi' }], signal: ctrl.signal });
  setTimeout(() => ctrl.abort(), 10);

  const aborted = await pending;
  assert.equal(aborted.ok, false);
  assert.equal(aborted.aborted, true);
  assert.equal(calls.length, 1, 'must not fall back to Ollama after caller abort');

  // Next request still tries OpenRouter first (circuit breaker was NOT tripped by caller abort)
  const next = await chat({ messages: [{ role: 'user', content: 'hi again' }] });
  assert.equal(next.ok, true);
  assert.equal(next.provider, 'openrouter');
  assert.equal(next.reply, 'Still healthy!');
});

test('Ollama receives temperature and max_tokens inside options (not top-level)', async () => {
  let capturedBody = null;
  const fetchImpl = async (url, init) => {
    capturedBody = JSON.parse(init.body);
    return new Response(JSON.stringify({
      message: { role: 'assistant', content: 'Online, Boss.' }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };

  const chat = createChat({ AI_PROVIDER: 'ollama', OLLAMA_BASE_URL: 'http://127.0.0.1:11434' }, { fetchImpl });
  const res = await chat({
    messages: [{ role: 'user', content: 'status' }],
    temperature: 0.4,
    max_tokens: 256
  });

  assert.equal(res.ok, true);
  assert.equal(res.provider, 'ollama');
  assert.deepEqual(capturedBody.options, { temperature: 0.4, num_predict: 256 });
  assert.equal('temperature' in capturedBody, false);
  assert.equal('max_tokens' in capturedBody, false);
});

test('streaming calls onReset before fallback provider and flushes trailing NDJSON/SSE lines at EOF', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('openrouter.ai')) {
      const encoder = new TextEncoder();
      let sent = false;
      const stream = new ReadableStream({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"PARTIAL"}}]}\n\n'));
          } else {
            controller.error(new Error('socket reset'));
          }
        }
      });
      return new Response(stream, { status: 200 });
    }
    // Fallback to Ollama NDJSON ending without a trailing newline
    return sseResponse([
      '{"message":{"content":"Clean "},"done":false}\n',
      '{"message":{"content":"reply"},"done":true}'
    ]);
  };

  const chat = createChat({
    OPENROUTER_API_KEY: 'sk-test',
    OLLAMA_BASE_URL: 'http://127.0.0.1:11434'
  }, { fetchImpl });

  let resets = 0;
  let buffer = '';
  const result = await chat({
    messages: [{ role: 'user', content: 'hi' }],
    onReset: () => { resets += 1; buffer = ''; },
    onDelta: (tok) => { buffer += tok; }
  });

  assert.equal(result.ok, true);
  assert.equal(result.provider, 'ollama');
  assert.ok(resets >= 1, 'onReset must fire when mid-stream fallback occurs');
  assert.equal(buffer, 'Clean reply', 'buffer contains only the clean fallback output including EOF line');
  assert.equal(result.reply, 'Clean reply');
});

test('OpenAI-compatible SSE stream flushes trailing data line without trailing newline', async () => {
  const fetchImpl = async () => sseResponse([
    'data: {"choices":[{"delta":{"content":"Hello "}}]}\n',
    'data: {"choices":[{"delta":{"content":"Boss"}}]}'
  ]);
  const chat = createChat({ OPENROUTER_API_KEY: 'sk-test' }, { fetchImpl });
  let buffer = '';
  const res = await chat({
    messages: [{ role: 'user', content: 'hi' }],
    onDelta: (tok) => { buffer += tok; }
  });
  assert.equal(res.ok, true);
  assert.equal(buffer, 'Hello Boss');
  assert.equal(res.reply, 'Hello Boss');
});
