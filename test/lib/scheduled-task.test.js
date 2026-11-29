/* The unattended half of schedule_task: a stored action is re-authorised at
   fire time and only runs when it is still allowed without approval. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const origCwd = process.cwd();
const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'friday-sched-task-'));
process.env.FRIDAY_HOME_DIR = fakeHome;
process.env.FRIDAY_AUDIT_LOG = path.join(fakeHome, 'audit.jsonl');
process.chdir(fakeHome);

const { documentsDir } = await import('../../server/lib/paths.js');
const { runScheduledTask } = await import('../../server/lib/scheduled-task.js');
const { policyHints, executeSkill } = await import('../../server/skills/registry.js');
const { authorize } = await import('../../server/security/kernel.js');

fs.mkdirSync(documentsDir, { recursive: true });
const scratch = fs.mkdtempSync(path.join(documentsDir, '.friday-sched-'));
fs.writeFileSync(path.join(scratch, 'budget.md'), '# Budget\n\nQuarterly travel budget approved.\n');

after(() => {
  delete process.env.FRIDAY_HOME_DIR;
  delete process.env.FRIDAY_AUDIT_LOG;
  process.chdir(origCwd);
  fs.rmSync(fakeHome, { recursive: true, force: true });
});

function collector() {
  const sent = [];
  return { sent, deliver: (payload) => { sent.push(payload); } };
}

/** Runs an action through the same kernel path the loop uses, then fires it. */
async function createAndFire(args) {
  const hints = policyHints('schedule_task', args);
  const decision = authorize({ tool: 'schedule_task', args, actor: 'agent', ...hints });
  assert.equal(decision.decision, 'allow', `creation must be allowed: ${decision.reason}`);
  const action = hints.__schedule;
  const { sent, deliver } = collector();
  const outcome = await runScheduledTask({ text: 'scheduled', action }, { deliver });
  return { action, outcome, sent };
}

test('a scheduled read-only tool really runs at fire time and reports back', async () => {
  const { outcome, sent } = await createAndFire({
    skill: 'list_dir',
    args: { parent: 'documents' },
    delay_minutes: 30
  });

  assert.equal(outcome.status, 'done');
  assert.equal(sent.length, 1);
  assert.match(sent[0].title, /TASK/);
  assert.equal(sent[0].speak, true);
  assert.ok(sent[0].body.length > 0);
});

test('an action the policy would now refuse is skipped, never run', async () => {
  // A stored action whose args reach a protected location must be denied at
  // fire time and reported, rather than executed unattended.
  const { sent, deliver } = collector();
  const outcome = await runScheduledTask(
    { action: { skill: 'index_folder', args: { path: 'C:\\Windows\\System32' } } },
    { deliver }
  );
  assert.equal(outcome.status, 'skipped');
  assert.match(sent[0].title, /SKIPPED/);
});

test('an unknown or non-schedulable skill is skipped, not executed', async () => {
  for (const job of [
    { action: { skill: 'run_command', args: { command: 'git', args: ['status'] } } },
    { action: { skill: 'write_file', args: { fileName: 'pwn.txt', content: 'x', parent: 'documents' } } },
    { action: { skill: 'open_desktop_app', args: { appName: 'notepad' } } },
    { action: { skill: 'delete_path', args: { name: 'budget.md', parent: 'documents' } } },
    { action: { skill: 'made_up_tool', args: {} } }
  ]) {
    const { sent, deliver } = collector();
    const outcome = await runScheduledTask(job, { deliver });
    assert.equal(outcome.status, 'skipped', `${job.action.skill} must be skipped at fire time`);
    assert.match(sent[0].title, /SKIPPED/);
  }
  assert.equal(fs.existsSync(path.join(documentsDir, 'pwn.txt')), false, 'write_file must never run unattended');
});

test('a job with no action is skipped rather than throwing', async () => {
  const { sent, deliver } = collector();
  const outcome = await runScheduledTask({ text: 'plain reminder' }, { deliver });
  assert.equal(outcome.status, 'skipped');
  assert.match(sent[0].body, /no action/i);
});

test('an allowed action still runs through the ordinary executor', async () => {
  // Proves the fire path uses the real skill, on real files.
  const hints = policyHints('search_knowledge', { query: 'travel budget' });
  const decision = authorize({ tool: 'search_knowledge', args: { query: 'travel budget' }, actor: 'scheduler', ...hints });
  assert.equal(decision.decision, 'allow');
  const result = await executeSkill('search_knowledge', { query: 'travel budget' }, hints, {});
  assert.equal(typeof result, 'string');

  fs.writeFileSync(path.join(scratch, 'note.md'), 'The travel budget for the Tokyo trip was approved.');
  const withFile = await createAndFire({
    skill: 'search_knowledge',
    args: { query: 'travel budget' },
    text: 'search my notes',
    delay_minutes: 15
  });
  assert.equal(withFile.outcome.status, 'done');
});
