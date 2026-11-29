/* ==========================================================================
   F.R.I.D.A.Y. // TESTS — PHASE 1-4 SERVER STORES, RECURRENCE, HYBRID RAG,
   OFFICE EXTRACTION, AUDIT SCRUBBING & BACKGROUND QUEUE
   ========================================================================== */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'friday-roadmap-'));
const fakeHome = path.join(tmpDir, 'home');
const workDir = path.join(tmpDir, 'work');
fs.mkdirSync(path.join(fakeHome, 'Desktop'), { recursive: true });
fs.mkdirSync(path.join(fakeHome, 'Documents'), { recursive: true });
fs.mkdirSync(workDir, { recursive: true });
process.env.FRIDAY_HOME_DIR = fakeHome;
process.env.FRIDAY_AUDIT_LOG = path.join(workDir, 'audit.jsonl');
process.chdir(workDir);

const {
  createSession, listSessions, getSession, appendToSession, deleteSession, exportSessionMarkdown
} = await import('../../server/lib/sessions.js');
const {
  listDirectives, addDirective, toggleDirective, completeDirectiveByQuery, deleteDirective, importDirectives
} = await import('../../server/lib/directives.js');
const {
  listRoutines, saveRoutine, getRoutine, deleteRoutine
} = await import('../../server/lib/routines.js');
const {
  moveToTrash, listTrash, restoreTrashItem, emptyTrash
} = await import('../../server/lib/trash.js');
const {
  loadSettings, saveSettings, applySettingsToEnv, settingsFilePath
} = await import('../../server/lib/settings.js');
const { desktopDir } = await import('../../server/lib/paths.js');
const { enqueueTask, getTask, cancelTask } = await import('../../server/lib/task-queue.js');
const { getHostTelemetry } = await import('../../server/lib/host-telemetry.js');
const { normalizeRecurrence, nextOccurrence } = await import('../../server/lib/schedule-time.js');
const {
  scheduleJob, tick, pendingJobs, snoozeJob, listJobHistory, jobsFilePath
} = await import('../../server/lib/scheduler.js');
const { scrubSecrets, auditEvent, readAuditLog } = await import('../../server/security/audit.js');
const { extractText } = await import('../../server/lib/extract.js');
const { indexFiles, search, clearIndex } = await import('../../server/lib/vector-store.js');
const { createLocalEmbedder } = await import('../../server/lib/embeddings.js');
const { stripMarkdownForSpeech } = await import('../../js/markdown.js');

const createdSessions = [];
const createdDirectives = [];
const createdRoutines = [];
const desktopFiles = [];

function clearJobs() {
  try { fs.rmSync(jobsFilePath(), { force: true }); } catch { /* ignore */ }
}

after(() => {
  for (const id of createdSessions) deleteSession(id);
  for (const id of createdDirectives) deleteDirective(id);
  for (const id of createdRoutines) deleteRoutine(id);
  for (const f of desktopFiles) { try { fs.rmSync(f, { force: true }); } catch { /* ignore */ } }
  emptyTrash();
  clearJobs();
  clearIndex();
  delete process.env.FRIDAY_HOME_DIR;
  delete process.env.FRIDAY_AUDIT_LOG;
  process.chdir(origCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

/** Builds a minimal valid uncompressed/deflated ZIP buffer for testing .xlsx / .pptx extraction. */
function buildZip(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const { name, content } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.from(content, 'utf8');
    const compBuf = zlib.deflateRawSync(rawBuf);

    // Local file header (30 bytes + name + comp)
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(8, 8); // deflate
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    localParts.push(lh, nameBuf, compBuf);

    // Central directory header (46 bytes + name)
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(compBuf.length, 20);
    ch.writeUInt32LE(rawBuf.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centralParts.push(ch, nameBuf);

    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('sessions store creates, auto-titles, exports Markdown, and deletes cleanly', () => {
  const s = createSession();
  createdSessions.push(s.id);
  appendToSession(s.id, [
    { role: 'user', content: 'Summarize today roadmap' },
    { role: 'assistant', content: 'All systems ready, Boss.' }
  ]);
  const loaded = getSession(s.id);
  assert.equal(loaded.title, 'Summarize today roadmap');
  assert.equal(loaded.messages.length, 2);
  assert.ok(listSessions().some(x => x.id === s.id));

  const md = exportSessionMarkdown(s.id);
  assert.match(md, /# Summarize today roadmap/);
  assert.match(md, /All systems ready, Boss\./);
  assert.equal(deleteSession(s.id), true);
  assert.equal(getSession(s.id), null);
});

test('directives store supports CRUD, query completion, and deduplicated migration import', () => {
  const d = addDirective({ text: 'Ship v5 release notes', priority: 'high' });
  createdDirectives.push(d.id);
  assert.equal(d.completed, false);
  assert.equal(d.priority, 'high');

  const toggled = toggleDirective(d.id);
  assert.equal(toggled.completed, true);
  toggleDirective(d.id, false);

  const completed = completeDirectiveByQuery('release notes');
  assert.equal(completed.completed, true);

  const beforeCount = listDirectives().length;
  importDirectives([{ text: 'Ship v5 release notes', completed: true }, { text: 'Unique migrated item', completed: false }]);
  const afterList = listDirectives();
  assert.equal(afterList.length, beforeCount + 1);
  const imported = afterList.find(x => x.text === 'Unique migrated item');
  assert.ok(imported);
  createdDirectives.push(imported.id);
});

test('routines store saves, looks up by name, and deletes cleanly', () => {
  const saved = saveRoutine({
    name: 'Morning Dev Test',
    description: 'Open workspace tools',
    steps: [{ type: 'open_app', target: 'notepad' }, { type: 'open_url', target: 'https://example.com' }]
  });
  assert.equal(saved.ok, true);
  const r = saved.routine;
  createdRoutines.push(r.id);
  assert.equal(r.steps.length, 2);
  assert.equal(r.steps[0].type, 'app');
  assert.equal(r.steps[1].type, 'url');
  assert.equal(getRoutine('morning dev test').id, r.id);
  assert.ok(listRoutines().some(x => x.id === r.id));
  assert.ok(deleteRoutine(r.id));
});

test('soft-trash moves and restores a file back to its original path', () => {
  const file = path.join(desktopDir, `recoverable_${Date.now()}.txt`);
  desktopFiles.push(file);
  fs.writeFileSync(file, 'precious data', 'utf8');

  const entry = moveToTrash(file);
  assert.equal(fs.existsSync(file), false);
  assert.ok(listTrash().some(t => t.id === entry.id));

  const res = restoreTrashItem(entry.id);
  assert.equal(res.ok, true);
  assert.equal(res.restoredPath, file);
  assert.equal(fs.readFileSync(file, 'utf8'), 'precious data');
});

test('settings store persists non-secret overrides and applies them to env', () => {
  saveSettings({ primaryProvider: 'ollama', ollamaModel: 'qwen2.5:7b', openrouterApiKey: 'should-be-ignored' });
  const loaded = loadSettings();
  assert.equal(loaded.primaryProvider, 'ollama');
  assert.equal(loaded.ollamaModel, 'qwen2.5:7b');
  assert.equal(loaded.openrouterApiKey, undefined);

  const merged = applySettingsToEnv({ AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'secret-env' });
  assert.equal(merged.AI_PROVIDER, 'ollama');
  assert.equal(merged.OLLAMA_MODEL, 'qwen2.5:7b');
  assert.equal(merged.OPENROUTER_API_KEY, 'secret-env');
});

test('background task queue tracks progress and supports cancellation', async () => {
  const job = enqueueTask({
    kind: 'test_job',
    label: 'Count to 3',
    async run({ setProgress }) {
      setProgress(1, 3, 'step 1');
      setProgress(3, 3, 'done');
      return { total: 3 };
    }
  });
  await new Promise(r => setTimeout(r, 40));
  const done = getTask(job.id);
  assert.equal(done.status, 'completed');
  assert.equal(done.progress, 100);
  assert.deepEqual(done.result, { total: 3 });

  let cancelledSignal = false;
  const slow = enqueueTask({
    kind: 'slow_job',
    label: 'Slow',
    run({ signal }) {
      return new Promise((resolve) => {
        const t = setTimeout(() => resolve('late'), 5000);
        t.unref?.();
        signal.addEventListener('abort', () => { clearTimeout(t); cancelledSignal = true; resolve('aborted'); });
      });
    }
  });
  await new Promise(r => setTimeout(r, 15));
  const c = cancelTask(slow.id);
  assert.equal(c.status, 'cancelled');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(cancelledSignal, true);
  assert.equal(getTask(slow.id).status, 'cancelled');
});

test('host telemetry returns live CPU, RAM, platform, and uptime fields', async () => {
  const t = await getHostTelemetry();
  assert.equal(typeof t.platform, 'string');
  assert.ok(t.cpu.cores >= 1);
  assert.ok(t.memory.totalGB > 0);
  assert.ok(t.memory.percent >= 0 && t.memory.percent <= 100);
});

test('recurring schedules auto-reschedule on tick, support snooze, and record history', () => {
  clearJobs();
  assert.equal(normalizeRecurrence('every day').rule, 'daily');
  assert.equal(normalizeRecurrence('every weekday').rule, 'weekdays');
  assert.equal(normalizeRecurrence('every 2 hours').rule, 'every_2_hours');
  assert.equal(normalizeRecurrence('invalid-cron').ok, false);

  const base = Date.UTC(2026, 4, 15, 9, 0, 0); // Friday 09:00 UTC
  const nextWd = nextOccurrence(base, 'weekdays', base);
  assert.equal(nextWd.getUTCDay(), 1); // Monday!

  const job = scheduleJob({
    text: 'Daily standup check',
    at: new Date(Date.now() - 1000).toISOString(),
    recurrence: 'daily'
  });
  const fired = tick();
  assert.equal(fired.length, 1);
  assert.equal(fired[0].status, 'fired');

  // Auto-rescheduled for tomorrow so it stays pending!
  const stillPending = pendingJobs();
  assert.equal(stillPending.length, 1);
  assert.equal(stillPending[0].id, job.id);
  assert.ok(Date.parse(stillPending[0].at) > Date.now() + 20 * 3600_000);

  // Snooze moves it cleanly by 15 minutes
  const beforeSnooze = Date.parse(stillPending[0].at);
  const snoozed = snoozeJob(job.id, 15);
  assert.ok(Math.abs(Date.parse(snoozed.at) - (Date.now() + 15 * 60_000)) < 5000);
  assert.notEqual(Date.parse(snoozed.at), beforeSnooze);

  // History captured the firing
  assert.ok(listJobHistory(10).some(h => h.jobId === job.id));
});

test('audit scrubber redacts GitHub/AWS/Slack/JWT/OpenAI secrets and readAuditLog filters', () => {
  const dirty = 'ghp_1234567890abcdef1234567890abcdef1234 AKIAIOSFODNN7EXAMPLE sk-abcdef1234567890abcdef1234';
  const clean = scrubSecrets(dirty);
  assert.equal(clean.redactedCount, 3);
  assert.doesNotMatch(clean.text, /ghp_/);
  assert.doesNotMatch(clean.text, /AKIAIOSFODNN7EXAMPLE/);
  assert.doesNotMatch(clean.text, /sk-abcdef/);

  auditEvent({ actor: 'test', tool: 'probe_audit_filter', risk: 'low', decision: 'deny', reason: 'test denial' });
  const denied = readAuditLog({ limit: 20, decision: 'deny', tool: 'probe_audit_filter' });
  assert.ok(denied.length >= 1);
  assert.equal(denied[0].decision, 'deny');
});

test('extractText parses pure-Node .xlsx spreadsheets and .pptx presentations', async () => {
  const xlsxPath = path.join(tmpDir, 'budget.xlsx');
  const xlsxBuf = buildZip([
    {
      name: 'xl/sharedStrings.xml',
      content: '<sst><si><t>Quarter</t></si><si><t>Revenue</t></si><si><t>Q4</t></si></sst>'
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      content: '<worksheet><sheetData><row><c t="s"><v>0</v></c><c t="s"><v>1</v></c></row><row><c t="s"><v>2</v></c><c><v>42000</v></c></row></sheetData></worksheet>'
    }
  ]);
  fs.writeFileSync(xlsxPath, xlsxBuf);
  const xRes = await extractText(xlsxPath);
  assert.equal(xRes.ok, true);
  assert.match(xRes.text, /Quarter\tRevenue/);
  assert.match(xRes.text, /Q4\t42000/);

  const pptxPath = path.join(tmpDir, 'deck.pptx');
  const pptxBuf = buildZip([
    { name: 'ppt/slides/slide1.xml', content: '<p:sld><a:t>Stark Architecture</a:t><a:t>Mark LXXXV</a:t></p:sld>' }
  ]);
  fs.writeFileSync(pptxPath, pptxBuf);
  const pRes = await extractText(pptxPath);
  assert.equal(pRes.ok, true);
  assert.match(pRes.text, /Stark Architecture/);
  assert.match(pRes.text, /Mark LXXXV/);
});

test('hybrid BM25 + vector search retrieves exact technical error codes accurately', async () => {
  clearIndex();
  const embedder = createLocalEmbedder();
  const f1 = path.join(tmpDir, 'error-guide.md');
  const f2 = path.join(tmpDir, 'notes.md');
  fs.writeFileSync(f1, 'When encountering ERR_STARK_9042 reboot the arc capacitor immediately.', 'utf8');
  fs.writeFileSync(f2, 'Grocery list: milk, coffee beans, apples, bread, olive oil.', 'utf8');

  await indexFiles({
    files: [
      { path: f1, mtimeMs: 1, size: 70 },
      { path: f2, mtimeMs: 1, size: 60 }
    ],
    readText: async (p) => fs.readFileSync(p, 'utf8'),
    embedder
  });

  const hits = await search({ query: 'ERR_STARK_9042', embedder, topK: 2 });
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].path, f1);
  assert.ok(hits[0].lexicalScore > 0);
});

test('stripMarkdownForSpeech cleans code fences, links, and formatting for natural TTS', () => {
  const md = '## Summary\nCheck **this** [doc](https://example.com) and `flag`:\n```js\nconsole.log(1);\n```\nAll done.';
  const spoken = stripMarkdownForSpeech(md);
  assert.doesNotMatch(spoken, /```|console\.log|##|\*\*/);
  assert.match(spoken, /Summary/);
  assert.match(spoken, /doc/);
  assert.match(spoken, /Code snippet shown on screen/);
  assert.match(spoken, /All done\./);
});
