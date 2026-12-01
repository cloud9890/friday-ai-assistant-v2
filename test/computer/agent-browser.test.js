import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAgentBrowser } from '../../server/computer/agent-browser.js';
import { handleWebAgent } from '../../server/web-agent/engine.js';

function browserHarness({ url = 'https://example.com/', tabs = null } = {}) {
  const calls = [];
  let currentUrl = url;
  const invoke = async (command, args = []) => {
    calls.push({ command, args });
    if (command === 'open') currentUrl = args[0];
    if (command === 'click' && args[0] === '@e9') currentUrl = 'https://accounts.google.com/signin';
    if (command === 'get' && args[0] === 'url') return { success: true, data: { url: currentUrl } };
    if (command === 'get' && args[0] === 'title') return { success: true, data: { title: 'Example' } };
    if (command === 'tab' && args[0] === 'list') return {
      success: true,
      data: { tabs: tabs || [{ id: 't1', url: currentUrl, title: 'Example' }] }
    };
    if (command === 'snapshot') return {
      success: true,
      data: { snapshot_id: 'snap1', snapshot: '- button "Continue" [ref=e1]' }
    };
    return { success: true, data: {} };
  };
  return { calls, invoke };
}

test('agent-browser adapter drives a closed command allowlist and returns @ref snapshots', async () => {
  const h = browserHarness();
  const result = await handleAgentBrowser({ action: 'navigate', url: 'https://example.com' }, { invoke: h.invoke });

  assert.equal(result.success, true);
  assert.equal(result.driver, 'agent-browser');
  assert.match(result.dom, /@e1/);
  assert.equal(result.url, 'https://example.com/');
  assert.deepEqual(h.calls.map(c => c.command), ['open', 'get', 'tab', 'snapshot', 'get']);
  assert.ok(h.calls.every(c => !['eval', 'cookies', 'storage', 'auth', 'state', 'download', 'upload', 'cdp'].includes(c.command)));
});

test('agent-browser refuses blocked input before starting a browser command', async () => {
  const h = browserHarness();
  const result = await handleAgentBrowser({ action: 'navigate', url: 'https://accounts.google.com/signin' }, { invoke: h.invoke });
  assert.equal(result.success, false);
  assert.match(result.error, /blocked/i);
  assert.equal(h.calls.length, 0);
});

test('agent-browser closes its isolated session after a blocked redirect and does not return a snapshot', async () => {
  const h = browserHarness();
  const result = await handleAgentBrowser({ action: 'click', elementId: '@e9' }, { invoke: h.invoke });
  assert.equal(result.success, false);
  assert.match(result.error, /blocked destination/i);
  assert.deepEqual(h.calls.map(c => c.command), ['click', 'get', 'tab', 'close']);
  assert.equal(h.calls.some(c => c.command === 'snapshot'), false);
});

test('agent-browser refuses selector-like strings: only fresh @eN refs can be acted on', async () => {
  const h = browserHarness();
  const result = await handleAgentBrowser({ action: 'click', elementId: '#submit' }, { invoke: h.invoke });
  assert.equal(result.success, false);
  assert.match(result.error, /@eN reference/i);
  assert.equal(h.calls.length, 0);
});

test('web engine dispatches explicitly selected agent-browser driver without changing the public action contract', async () => {
  const h = browserHarness();
  const result = await handleWebAgent(
    { action: 'getDOM' },
    { driver: 'agent-browser', agentBrowser: { invoke: h.invoke } }
  );
  assert.equal(result.success, true);
  assert.equal(result.driver, 'agent-browser');
  assert.match(result.markdown, /Continue/);
});
