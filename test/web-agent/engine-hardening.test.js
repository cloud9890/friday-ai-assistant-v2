/* Regression tests for web-agent engine redirect checks, screenshot prompt, pressKeys, and closeTab. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleWebAgent } from '../../server/web-agent/engine.js';
import { pressKeys } from '../../server/web-agent/actions.js';

function fakePage(initialUrl = 'https://example.com/') {
  let currentUrl = initialUrl;
  return {
    url: () => currentUrl,
    _setUrl(u) { currentUrl = u; },
    title: async () => 'Example',
    goto: async (u) => { currentUrl = u; },
    mainFrame: () => ({ $: async () => null, evaluate: async () => null }),
    frames: () => []
  };
}

function fakeSession(page) {
  let closeTabAwaited = false;
  let closedTabIds = [];
  const tab = { id: 'tab-1', page };
  return {
    activeTabId: 'tab-1',
    get _closeTabAwaited() { return closeTabAwaited; },
    get _closedTabIds() { return closedTabIds; },
    getTab: (id) => (id === 'tab-1' ? tab : null),
    ensureActivePage: async () => tab,
    adoptPopups: async () => [],
    takeBlockedPopups: () => [],
    newTab: async () => {
      const p2 = fakePage('http://localhost:5173/api/agent');
      return { id: 'tab-2', page: p2 };
    },
    closeTab: async (id) => {
      await new Promise(r => setTimeout(r, 15));
      closeTabAwaited = true;
      closedTabIds.push(id);
      return true;
    }
  };
}

const dummySnapshot = async (page) => ({
  markdown: '# ok',
  elements: [],
  title: 'Example',
  url: page.url(),
  truncated: false
});

test('reload, type, keypress, and openTab enforce landed-URL policy and blank/close blocked targets', async () => {
  const page = fakePage('https://example.com/');
  const session = fakeSession(page);

  // reload redirects to accounts.google.com
  const reloadRes = await handleWebAgent({ action: 'reload' }, {
    session,
    snapshotDOMWithRetry: dummySnapshot,
    reloadPage: async (p) => { p._setUrl('https://accounts.google.com/signin'); return { ok: true }; }
  });
  assert.equal(reloadRes.success, false);
  assert.match(reloadRes.error, /blocked destination/i);
  assert.equal(page.url(), 'about:blank', 'blocked reload page must be blanked');

  // type with submit redirects to blocked destination
  page._setUrl('https://example.com/');
  const typeRes = await handleWebAgent({ action: 'type', elementId: 'el-1', text: 'go', submit: true }, {
    session,
    snapshotDOMWithRetry: dummySnapshot,
    typeInto: async (p) => { p._setUrl('https://login.microsoftonline.com/'); return { ok: true }; }
  });
  assert.equal(typeRes.success, false);
  assert.match(typeRes.error, /blocked destination/i);
  assert.equal(page.url(), 'about:blank');

  // keypress navigates to FRIDAY own UI port
  page._setUrl('https://example.com/');
  const keyRes = await handleWebAgent({ action: 'keypress', keys: 'Enter' }, {
    session,
    snapshotDOMWithRetry: dummySnapshot,
    pressKeys: async (p) => { p._setUrl('http://localhost:5173/'); return { ok: true }; }
  });
  assert.equal(keyRes.success, false);
  assert.match(keyRes.error, /blocked destination/i);
  assert.equal(page.url(), 'about:blank');

  // openTab lands on FRIDAY own UI port -> closed and refused
  page._setUrl('https://example.com/');
  const openRes = await handleWebAgent({ action: 'openTab', url: 'https://example.com/ok' }, {
    session,
    snapshotDOMWithRetry: dummySnapshot
  });
  assert.equal(openRes.success, false);
  assert.match(openRes.error, /blocked destination/i);
  assert.ok(session._closedTabIds.includes('tab-2'), 'blocked new tab must be closed');
});

test('screenshot forwards prompt (and falls back to query) into runVisionAnalysis', async () => {
  const page = fakePage('https://example.com/');
  const session = fakeSession(page);
  const seenPrompts = [];

  const visionStub = async ({ text }) => {
    seenPrompts.push(text);
    return { choices: [{ message: { content: `Vision: ${text}` } }] };
  };

  const res1 = await handleWebAgent({ action: 'screenshot', prompt: 'Read the chart numbers' }, {
    session,
    captureScreenshot: async () => 'data:image/jpeg;base64,ZmFrZQ==',
    runVisionAnalysis: visionStub
  });
  assert.equal(res1.success, true);
  assert.equal(res1.analysis, 'Vision: Read the chart numbers');

  const res2 = await handleWebAgent({ action: 'screenshot', query: 'Read the error toast' }, {
    session,
    captureScreenshot: async () => 'data:image/jpeg;base64,ZmFrZQ==',
    runVisionAnalysis: visionStub
  });
  assert.equal(res2.success, true);
  assert.equal(res2.analysis, 'Vision: Read the error toast');
  assert.deepEqual(seenPrompts, ['Read the chart numbers', 'Read the error toast']);
});

test('closeTab awaits asynchronous session.closeTab', async () => {
  const page = fakePage('https://example.com/');
  const session = fakeSession(page);
  const res = await handleWebAgent({ action: 'closeTab' }, { session });
  assert.equal(res.success, true);
  assert.equal(session._closeTabAwaited, true);
});

test('pressKeys holds modifiers, presses key, and always releases modifiers in reverse order', async () => {
  const events = [];
  const page = {
    waitForNavigation: async () => null,
    waitForNetworkIdle: async () => null,
    keyboard: {
      down: async (k) => events.push(`down:${k}`),
      press: async (k) => events.push(`press:${k}`),
      up: async (k) => events.push(`up:${k}`)
    }
  };
  const r1 = await pressKeys(page, 'Control+Shift+T');
  assert.equal(r1.ok, true);
  assert.deepEqual(events, [
    'down:Control',
    'down:Shift',
    'press:T',
    'up:Shift',
    'up:Control'
  ]);

  // Modifiers are still released even when press throws
  const events2 = [];
  const failingPage = {
    waitForNavigation: async () => null,
    waitForNetworkIdle: async () => null,
    keyboard: {
      down: async (k) => events2.push(`down:${k}`),
      press: async () => { throw new Error('boom'); },
      up: async (k) => events2.push(`up:${k}`)
    }
  };
  await assert.rejects(() => pressKeys(failingPage, 'Control+A'), /boom/);
  assert.deepEqual(events2, ['down:Control', 'up:Control']);
});
