import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleAgentDesktop } from '../../server/computer/agent-desktop.js';
import { handleDesktopAgent } from '../../server/desktop-agent/engine.js';

function desktopHarness() {
  const calls = [];
  const invoke = async (command, args = [], options = {}) => {
    calls.push({ command, args, options });
    if (command === 'snapshot') return {
      ok: true,
      data: {
        app: 'notepad', window_id: 'win-1', snapshot_id: 's0001', ref_count: 2, complete: true,
        tree: { role: 'window', name: 'Notes', children: [{ role: 'button', name: 'Save', ref_id: '@s0001:e2' }] }
      }
    };
    if (command === 'list-apps') return { ok: true, data: { apps: [{ name: 'Notepad' }] } };
    if (command === 'list-windows') return { ok: true, data: { windows: [{ id: 'win-1', app: 'notepad' }] } };
    return { ok: true, data: { delivered: true } };
  };
  return { calls, invoke };
}

test('agent-desktop snapshot exposes qualified accessibility refs only', async () => {
  const h = desktopHarness();
  const result = await handleAgentDesktop({ action: 'observe', appName: 'notepad' }, { invoke: h.invoke });

  assert.equal(result.success, true);
  assert.equal(result.driver, 'agent-desktop');
  assert.match(result.observation, /@s0001:e2/);
  assert.equal(h.calls[0].command, 'snapshot');
  assert.ok(h.calls[0].args.includes('--interactive-only'));
  assert.ok(h.calls[0].args.includes('--compact'));
  assert.ok(h.calls[0].args.includes('--app'));
});

test('agent-desktop pipes set-value text over stdin and refreshes the snapshot', async () => {
  const h = desktopHarness();
  const result = await handleAgentDesktop({
    action: 'setValue', appName: 'notepad', elementRef: '@s0001:e2', text: 'private note'
  }, { invoke: h.invoke });

  assert.equal(result.success, true);
  assert.deepEqual(h.calls.map(c => c.command), ['set-value', 'snapshot']);
  assert.deepEqual(h.calls[0].args, ['@s0001:e2', '--stdin']);
  assert.equal(h.calls[0].options.stdin, 'private note');
  assert.equal(h.calls[0].args.includes('private note'), false);
  assert.match(result.observation, /Save/);
});

test('agent-desktop rejects non-qualified refs and never forwards a raw selector', async () => {
  const h = desktopHarness();
  const result = await handleAgentDesktop({ action: 'click', appName: 'notepad', elementRef: '#save' }, { invoke: h.invoke });
  assert.equal(result.success, false);
  assert.match(result.error, /qualified @snapshot:eN reference/i);
  assert.equal(h.calls.length, 0);
});

test('agent-desktop keeps its upstream launch, clipboard, and physical-input commands out of the model surface', async () => {
  const h = desktopHarness();
  const result = await handleAgentDesktop({ action: 'launch', appName: 'notepad' }, { invoke: h.invoke });
  assert.equal(result.success, false);
  assert.match(result.error, /Unknown desktop agent action/);
  assert.equal(h.calls.length, 0);
});

test('desktop engine dispatches explicitly selected agent-desktop backend', async () => {
  const h = desktopHarness();
  const result = await handleDesktopAgent(
    { action: 'listWindows', appName: 'notepad' },
    { driver: 'agent-desktop', agentDesktop: { invoke: h.invoke } }
  );
  assert.equal(result.success, true);
  assert.equal(result.driver, 'agent-desktop');
  assert.equal(h.calls[0].command, 'list-windows');
});
