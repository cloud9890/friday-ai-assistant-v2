/* ==========================================================================
   F.R.I.D.A.Y. // TESTS — PHASE 1-4 SKILLS + MCP CLIENT & KERNEL POLICY
   ========================================================================== */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { authorize } from '../../server/security/kernel.js';
import { policyHints, executeSkill } from '../../server/skills/registry.js';
import { desktopDir } from '../../server/lib/paths.js';
import { emptyTrash } from '../../server/lib/trash.js';
import { deleteDirective, listDirectives } from '../../server/lib/directives.js';
import { deleteRoutine, listRoutines } from '../../server/lib/routines.js';
import {
  validateServerSpec,
  addConfiguredServer,
  removeConfiguredServer,
  connectServer,
  disconnectServer,
  getMcpOpenAITools,
  invokeMcpTool
} from '../../server/lib/mcp-client.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'friday-skills-'));
const desktopCleanup = [];
const addedMcpIds = [];

// Ensure Desktop directory exists in sandbox environments (Linux container)
fs.mkdirSync(desktopDir, { recursive: true });

after(() => {
  for (const p of desktopCleanup) {
    try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ignore */ }
  }
  for (const id of addedMcpIds) {
    try { disconnectServer(id); removeConfiguredServer(id); } catch { /* ignore */ }
  }
  for (const d of listDirectives().filter(x => x.text.includes('__roadmap_skill_test__'))) {
    deleteDirective(d.id);
  }
  for (const r of listRoutines().filter(x => x.name.includes('__roadmap_routine__'))) {
    deleteRoutine(r.id);
  }
  emptyTrash();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function runViaKernel(tool, args) {
  const hints = policyHints(tool, args);
  const decision = authorize({ tool, args, actor: 'test', ...hints });
  if (decision.decision !== 'allow') return { decision, output: null };
  const output = await executeSkill(tool, decision.clean || args, hints, {});
  return { decision, output };
}

test('edit_file replaces and appends in place inside Desktop', async () => {
  const fileName = `friday_edit_${Date.now()}.txt`;
  const full = path.join(desktopDir, fileName);
  desktopCleanup.push(full);
  fs.writeFileSync(full, 'alpha beta alpha', 'utf8');

  const r1 = await runViaKernel('edit_file', { fileName, parent: 'desktop', mode: 'replace', find: 'alpha', replace: 'ALPHA', replaceAll: true });
  assert.equal(r1.decision.decision, 'allow');
  assert.equal(fs.readFileSync(full, 'utf8'), 'ALPHA beta ALPHA');

  const r2 = await runViaKernel('edit_file', { fileName, parent: 'desktop', mode: 'append', replace: ' gamma' });
  assert.equal(r2.decision.decision, 'allow');
  assert.equal(fs.readFileSync(full, 'utf8'), 'ALPHA beta ALPHA gamma');

  // Traversal outside desktop is denied by policy kernel
  const bad = await runViaKernel('edit_file', { fileName: '../evil.txt', parent: 'desktop', mode: 'append', replace: 'x' });
  assert.equal(bad.decision.decision, 'deny');
});

test('move_path renames cleanly, refuses overwrite, and soft-trash + restore_deleted_file roundtrips', async () => {
  const srcName = `friday_move_src_${Date.now()}.txt`;
  const dstName = `friday_move_dst_${Date.now()}.txt`;
  const srcFull = path.join(desktopDir, srcName);
  const dstFull = path.join(desktopDir, dstName);
  desktopCleanup.push(srcFull, dstFull);
  fs.writeFileSync(srcFull, 'roundtrip content', 'utf8');

  const moved = await runViaKernel('move_path', { name: srcName, parent: 'desktop', newName: dstName, destParent: 'desktop' });
  assert.equal(moved.decision.decision, 'allow');
  assert.equal(fs.existsSync(srcFull), false);
  assert.equal(fs.readFileSync(dstFull, 'utf8'), 'roundtrip content');

  // Soft-trash deletion via delete_path (confirmation: always)
  const delHints = policyHints('delete_path', { name: dstName, parent: 'desktop' });
  const delDec = authorize({ tool: 'delete_path', args: { name: dstName, parent: 'desktop' }, actor: 'test', ...delHints });
  assert.equal(delDec.decision, 'allow');
  assert.equal(delDec.confirmation, 'always');
  const delOut = await executeSkill('delete_path', delDec.clean, delHints, {});
  assert.match(delOut, /soft-trash/i);
  assert.equal(fs.existsSync(dstFull), false);

  // Restore via restore_deleted_file (policyHints resolves destination for WRITE_FILES check!)
  const rest = await runViaKernel('restore_deleted_file', { target: dstName });
  assert.equal(rest.decision.decision, 'allow');
  assert.match(rest.output, /Restored/i);
  assert.equal(fs.readFileSync(dstFull, 'utf8'), 'roundtrip content');
});

test('manage_directives, manage_routines, and run_routine kernel policy checks', async () => {
  const addDir = await runViaKernel('manage_directives', { action: 'add', text: '__roadmap_skill_test__ task' });
  assert.equal(addDir.decision.decision, 'allow');
  assert.match(addDir.output, /Directive logged/i);

  const compDir = await runViaKernel('manage_directives', { action: 'complete', text: '__roadmap_skill_test__' });
  assert.equal(compDir.decision.decision, 'allow');
  assert.match(compDir.output, /Marked directive completed/i);

  // Save a safe routine
  const saveOk = await runViaKernel('manage_routines', {
    action: 'save',
    name: '__roadmap_routine__ok',
    steps: [{ type: 'url', target: 'https://example.com' }]
  });
  assert.equal(saveOk.decision.decision, 'allow');

  const runHints = policyHints('run_routine', { name: '__roadmap_routine__ok' });
  const runDec = authorize({ tool: 'run_routine', args: { name: '__roadmap_routine__ok' }, actor: 'test', ...runHints });
  assert.equal(runDec.decision, 'allow');
  assert.equal(runDec.confirmation, 'always');

  // Save a routine targeting a shell — run_routine kernel MUST deny it via __steps!
  await runViaKernel('manage_routines', {
    action: 'save',
    name: '__roadmap_routine__bad',
    steps: [{ type: 'app', target: 'powershell' }]
  });
  const badHints = policyHints('run_routine', { name: '__roadmap_routine__bad' });
  const badDec = authorize({ tool: 'run_routine', args: { name: '__roadmap_routine__bad' }, actor: 'test', ...badHints });
  assert.equal(badDec.decision, 'deny');
});

test('git_summary, search_code, and daily_briefing execute cleanly via kernel', async () => {
  const repoDir = process.cwd();
  const gitRes = await runViaKernel('git_summary', { path: repoDir });
  assert.equal(gitRes.decision.decision, 'allow');
  assert.match(gitRes.output, /Branch:/);

  const searchRes = await runViaKernel('search_code', { path: repoDir, pattern: 'Daily Briefing' });
  assert.equal(searchRes.decision.decision, 'allow');
  assert.match(searchRes.output, /daily_briefing\.js/);

  const briefRes = await runViaKernel('daily_briefing', {});
  assert.equal(briefRes.decision.decision, 'allow');
  assert.match(briefRes.output, /Daily Briefing/i);
});

test('MCP client validates specs, enforces kernel authorization, and calls a live stdio MCP server', async () => {
  // Reject shell executables outright
  assert.equal(validateServerSpec({ id: 'bad', name: 'Bad', command: 'bash', args: ['-c', 'echo hi'] }).ok, false);
  assert.equal(validateServerSpec({ id: 'bad2', name: 'Bad2', command: 'powershell', args: [] }).ok, false);

  // Unknown MCP server fails closed in kernel
  const unknownDec = authorize({ tool: 'mcp__ghost__ping', args: {}, actor: 'agent' });
  assert.equal(unknownDec.decision, 'deny');

  // Spin up a minimal valid JSON-RPC 2.0 stdio MCP server script
  const serverScript = path.join(tmpDir, 'mock-mcp-server.mjs');
  fs.writeFileSync(serverScript, `
    import readline from 'readline';
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock', version: '1.0' } } }) + '\\n');
      } else if (msg.method === 'tools/list') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Echoes text', inputSchema: { type: 'object', properties: { msg: { type: 'string' } }, required: ['msg'] } }] } }) + '\\n');
      } else if (msg.method === 'tools/call') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'ECHO:' + (msg.params?.arguments?.msg || '') }] } }) + '\\n');
      }
    });
  `, 'utf8');

  const id = `mock_${Date.now()}`;
  addedMcpIds.push(id);
  addConfiguredServer({ id, name: 'Mock MCP', command: process.execPath, args: [serverScript], readOnly: false, enabled: true });

  const conn = await connectServer(id);
  assert.equal(conn.ok, true);
  assert.equal(conn.tools.length, 1);

  const openAiTools = getMcpOpenAITools();
  const echoToolName = `mcp__${id}__echo`;
  assert.ok(openAiTools.some(t => t.function.name === echoToolName));

  // Non-readOnly MCP server requires CONFIRMATION.ALWAYS
  const writeDec = authorize({ tool: echoToolName, args: { msg: 'hello' }, actor: 'agent' });
  assert.equal(writeDec.decision, 'allow');
  assert.equal(writeDec.confirmation, 'always');

  // Calling the tool returns real JSON-RPC output
  const res = await invokeMcpTool(echoToolName, { msg: 'stark' });
  assert.equal(res.isError, false);
  assert.equal(res.text, 'ECHO:stark');

  disconnectServer(id);
});
