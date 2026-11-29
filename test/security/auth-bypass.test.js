/* Regression tests for API authentication middleware path canonicalization and bypasses. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAuth, isApiPath, inspectPath } from '../../server/middleware/authentication.js';

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: '',
    ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(chunk = '') {
      this.body += String(chunk);
      this.ended = true;
    }
  };
}

function makeMiddleware() {
  const auth = createAuth();
  let handler = null;
  auth.install({ use(fn) { handler = fn; } });
  return { auth, handler };
}

function runMiddleware(handler, url, extraHeaders = {}) {
  return new Promise((resolve) => {
    const req = { url, headers: { host: 'localhost:5173', ...extraHeaders } };
    const res = fakeRes();
    let passed = false;
    handler(req, res, () => { passed = true; resolve({ passed, res }); });
    if (!passed) resolve({ passed: false, res });
  });
}

test('isApiPath detects uppercase, mixed-case, encoded, and traversal API paths', () => {
  for (const u of [
    '/api/agent',
    '/API/agent',
    '/Api/Chat',
    '/api/health/../agent',
    '/aPi/%61gent',
    '/foo/../api/memory'
  ]) {
    assert.equal(isApiPath({ url: u }), true, `${u} must be recognized as an API path`);
  }
  assert.equal(isApiPath({ url: '/index.html' }), false);
  assert.equal(isApiPath({ url: '/app.js' }), false);
});

test('inspectPath marks traversal, encoded, and backslash paths as non-canonical', () => {
  assert.equal(inspectPath({ url: '/api/health' }).isCanonical, true);
  assert.equal(inspectPath({ url: '/api/health/../agent' }).isCanonical, false);
  assert.equal(inspectPath({ url: '/api/./health' }).isCanonical, false);
  assert.equal(inspectPath({ url: '/api/%68ealth' }).isCanonical, false);
  assert.equal(inspectPath({ url: '/api\\health' }).isCanonical, false);
});

test('unauthenticated requests cannot bypass auth via case, encoding, or traversal', async () => {
  const { handler } = makeMiddleware();

  for (const bypassUrl of [
    '/api/agent',
    '/API/agent',
    '/Api/Chat',
    '/api/health/../agent',
    '/api/auth/session/../agent',
    '/api/./health',
    '/api/HEALTH',
    '/api/%68ealth',
    '/foo/../api/memory'
  ]) {
    const { passed, res } = await runMiddleware(handler, bypassUrl);
    assert.equal(passed, false, `${bypassUrl} must NOT bypass auth`);
    assert.equal(res.statusCode, 401, `${bypassUrl} must return 401`);
  }
});

test('canonical public endpoints stay accessible without a session cookie', async () => {
  const { handler } = makeMiddleware();
  for (const pub of ['/api/health', '/api/auth/session', '/api/health?v=1']) {
    const { passed } = await runMiddleware(handler, pub);
    assert.equal(passed, true, `${pub} should be allowed`);
  }
});

test('an issued friday_sid session cookie authorizes API requests', async () => {
  const { auth, handler } = makeMiddleware();
  const bootstrapRes = fakeRes();
  auth.issueCookie(bootstrapRes);
  const sidPair = bootstrapRes.headers['set-cookie'].split(';')[0];

  const { passed } = await runMiddleware(handler, '/api/agent', { cookie: sidPair });
  assert.equal(passed, true);

  const { passed: blocked, res } = await runMiddleware(handler, '/API/agent');
  assert.equal(blocked, false);
  assert.equal(res.statusCode, 401);
});
