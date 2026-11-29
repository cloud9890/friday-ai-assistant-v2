/* Regression tests for skill & policy hardening: fail-closed hints, same-format image conversion, volume 0, sensitive apps, .env extraction. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'friday-skillhard-'));
process.env.FRIDAY_HOME_DIR = fakeHome;
process.env.FRIDAY_AUDIT_LOG = path.join(fakeHome, 'audit.jsonl');

const { desktopDir } = await import('../../server/lib/paths.js');
const { authorize } = await import('../../server/security/kernel.js');
const { policyHints, executeSkill } = await import('../../server/skills/registry.js');
const { isSensitiveTarget, validateProcessTarget, resolveApp } = await import('../../server/security/app-policy.js');
const { TEXT_EXTENSIONS, isExtractable } = await import('../../server/lib/extract.js');
const { default: volumeSkill } = await import('../../server/skills/change_system_volume.js');

fs.mkdirSync(desktopDir, { recursive: true });

after(() => {
  delete process.env.FRIDAY_HOME_DIR;
  delete process.env.FRIDAY_AUDIT_LOG;
  fs.rmSync(fakeHome, { recursive: true, force: true });
});

test('kernel fails closed when file skills omit path hints or carry __policyError', () => {
  for (const [tool, args] of [
    ['write_file', { fileName: '', content: 'hi', parent: 'desktop' }],
    ['write_file', { fileName: '../evil.txt', content: 'hi', parent: 'desktop' }],
    ['create_folder', { name: '', parent: 'desktop' }],
    ['delete_path', { name: '../outside.txt', parent: 'desktop' }],
    ['zip_folder', { name: '../outside', parent: 'desktop' }],
    ['convert_image', { name: '../outside.png', parent: 'desktop', format: 'jpg' }],
    ['list_dir', { parent: 'not_a_folder' }]
  ]) {
    const hints = policyHints(tool, args);
    const decision = authorize({ tool, args, actor: 'agent', ...hints });
    assert.equal(decision.decision, 'deny', `${tool}(${JSON.stringify(args)}) must fail closed`);
  }
});

test('convert_image refuses same-format conversion without destroying source file', async () => {
  const img = path.join(desktopDir, 'pic.jpg');
  fs.writeFileSync(img, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
  const args = { name: 'pic.jpg', parent: 'desktop', format: 'jpg' };
  const hints = policyHints('convert_image', args);
  const decision = authorize({ tool: 'convert_image', args, actor: 'agent', ...hints });
  assert.equal(decision.decision, 'allow');
  const reply = await executeSkill('convert_image', decision.clean, hints, {});
  assert.match(reply, /already in jpg format/i);
  assert.equal(fs.existsSync(img), true);
});

test('change_system_volume accepts amount: 0 without falsely claiming amount is missing', async () => {
  const out = await volumeSkill.execute({ action: 'set', amount: 0 });
  assert.doesNotMatch(out, /requires an amount/i);
});

test('isSensitiveTarget and validateProcessTarget block shells/terminals; macro denies them', () => {
  for (const target of [
    'powershell',
    'PowerShell 7',
    'pwsh',
    'Windows Terminal',
    'wt',
    'Command Prompt',
    'cmd.exe',
    'Git Bash',
    'wsl'
  ]) {
    assert.equal(isSensitiveTarget(target, target), true, `${target} must be treated as sensitive`);
    assert.equal(validateProcessTarget(target).ok, false, `${target} must not be UIA-automated`);
  }
  assert.equal(isSensitiveTarget('Notepad', 'notepad.exe'), false);
  assert.equal(validateProcessTarget('notepad').ok, true);
  assert.equal(resolveApp('wt').sensitive, true);

  const macroDecision = authorize({
    tool: 'run_macro',
    args: { steps: [{ type: 'open_app', appName: 'wt' }] },
    actor: 'agent'
  });
  assert.equal(macroDecision.decision, 'deny');
});

test('.env is excluded from knowledge base TEXT_EXTENSIONS and isExtractable()', () => {
  assert.equal(TEXT_EXTENSIONS.has('.env'), false);
  assert.equal(isExtractable('/tmp/project/.env'), false);
});
