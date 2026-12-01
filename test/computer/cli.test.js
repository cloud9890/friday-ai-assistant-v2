import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ComputerDriverError, buildComputerCliEnv, parseDriverJson, runComputerCli
} from '../../server/computer/cli.js';

test('computer CLI environment keeps OS runtime values but never forwards FRIDAY secrets', () => {
  const env = buildComputerCliEnv({
    HOME: '/tmp/home', PATH: '/usr/bin', LANG: 'en_US.UTF-8',
    OPENROUTER_API_KEY: 'secret', GROQ_API_KEY: 'secret',
    FRIDAY_BROWSER_DRIVER: 'agent-browser', NODE_OPTIONS: '--require unsafe'
  });
  assert.deepEqual(env, { HOME: '/tmp/home', PATH: '/usr/bin', LANG: 'en_US.UTF-8' });
  assert.equal(env.OPENROUTER_API_KEY, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
});

test('computer driver JSON protocol is strict and does not scan noisy output', () => {
  assert.deepEqual(parseDriverJson('{"success":true,"data":{"ok":1}}', 'test'), {
    success: true, data: { ok: 1 }
  });
  assert.throws(() => parseDriverJson('notice\n{"success":true}', 'test'), error =>
    error instanceof ComputerDriverError && error.code === 'MALFORMED_OUTPUT'
  );
  assert.throws(() => parseDriverJson('[]', 'test'), error =>
    error instanceof ComputerDriverError && error.code === 'MALFORMED_OUTPUT'
  );
});

test('fixed CLI runner uses shell:false and passes text by stdin, not in argv', async () => {
  const seen = {};
  const { EventEmitter } = await import('node:events');
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.end = (text) => { seen.stdin = text; };
  child.kill = () => {};

  const result = await runComputerCli('/fixed/driver', ['set-value', '@s0001:e2', '--stdin'], {
    stdin: 'do not expose me in argv',
    spawnImpl: (file, args, options) => {
      seen.file = file;
      seen.args = args;
      seen.options = options;
      queueMicrotask(() => {
        child.stdout.emit('data', Buffer.from('{"ok":true}'));
        child.emit('close', 0, null);
      });
      return child;
    }
  });

  assert.equal(result.stdout, '{"ok":true}');
  assert.equal(seen.file, '/fixed/driver');
  assert.deepEqual(seen.args, ['set-value', '@s0001:e2', '--stdin']);
  assert.equal(seen.options.shell, false);
  assert.equal(seen.options.windowsHide, true);
  assert.equal(seen.stdin, 'do not expose me in argv');
  assert.equal(seen.args.includes('do not expose me in argv'), false);
});
