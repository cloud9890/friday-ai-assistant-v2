/* Unit tests for shared HTTP body readers and error handling. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { HttpBodyError, readJsonBody, readRawBody, sendBodyError, sendJson } from '../../server/lib/http-utils.js';

function streamOf(chunks) {
  return Readable.from(chunks.map(c => (Buffer.isBuffer(c) ? c : Buffer.from(c))));
}

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    headersSent: false,
    writableEnded: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(chunk = '') {
      this.body += String(chunk);
      this.writableEnded = true;
    }
  };
}

test('readJsonBody parses valid JSON and returns {} for empty or whitespace bodies', async () => {
  assert.deepEqual(await readJsonBody(streamOf(['{"a":1,"b":"ok"}'])), { a: 1, b: 'ok' });
  assert.deepEqual(await readJsonBody(streamOf(['   '])), {});
  assert.deepEqual(await readJsonBody(streamOf([])), {});
});

test('readJsonBody throws HttpBodyError 400 on malformed JSON', async () => {
  await assert.rejects(
    () => readJsonBody(streamOf(['{"broken": '])),
    (err) => err instanceof HttpBodyError && err.statusCode === 400
  );
});

test('readJsonBody and readRawBody throw HttpBodyError 413 when exceeding limitBytes', async () => {
  await assert.rejects(
    () => readJsonBody(streamOf(['x'.repeat(200)]), 100),
    (err) => err instanceof HttpBodyError && err.statusCode === 413
  );
  await assert.rejects(
    () => readRawBody(streamOf([Buffer.alloc(150)]), 100),
    (err) => err instanceof HttpBodyError && err.statusCode === 413
  );
});

test('sendBodyError formats HttpBodyError status and JSON payload cleanly', () => {
  const res = fakeRes();
  sendBodyError(res, new HttpBodyError(413, 'Request body too large'));
  assert.equal(res.statusCode, 413);
  assert.equal(res.headers['connection'], 'close');
  assert.deepEqual(JSON.parse(res.body), { error: 'Request body too large' });

  const res2 = fakeRes();
  sendBodyError(res2, new Error('generic'));
  assert.equal(res2.statusCode, 400);
  assert.deepEqual(JSON.parse(res2.body), { error: 'generic' });
});

test('sendJson writes status, Content-Type, and serialized payload', () => {
  const res = fakeRes();
  sendJson(res, 201, { ok: true });
  assert.equal(res.statusCode, 201);
  assert.equal(res.headers['content-type'], 'application/json');
  assert.deepEqual(JSON.parse(res.body), { ok: true });
});
