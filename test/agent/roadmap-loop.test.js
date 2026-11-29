/* ==========================================================================
   F.R.I.D.A.Y. // TESTS — AGENT MULTIMODAL ATTACHMENTS, MCP LOOP & HUD ROUTES
   ========================================================================== */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Readable } from 'stream';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'friday-agent-routes-'));
const fakeHome = path.join(tmpDir, 'home');
const workDir = path.join(tmpDir, 'work');
fs.mkdirSync(path.join(fakeHome, 'Desktop'), { recursive: true });
fs.mkdirSync(path.join(fakeHome, 'Documents'), { recursive: true });
fs.mkdirSync(workDir, { recursive: true });
process.env.FRIDAY_HOME_DIR = fakeHome;
process.env.FRIDAY_AUDIT_LOG = path.join(workDir, 'audit.jsonl');
process.chdir(workDir);

const { runAgentTurn } = await import('../../server/agent/loop.js');
const { default: fridayAgentPlugin } = await import('../../vite-plugin-agent.js');
const {
  addConfiguredServer, removeConfiguredServer, connectServer, disconnectServer
} = await import('../../server/lib/mcp-client.js');
const { deleteSession } = await import('../../server/lib/sessions.js');
const { deleteDirective, listDirectives } = await import('../../server/lib/directives.js');
const { deleteRoutine, listRoutines } = await import('../../server/lib/routines.js');
const { deleteFact } = await import('../../server/memory/store.js');

const cleanupMcp = [];
const cleanupSessions = [];

after(() => {
  for (const id of cleanupMcp) {
    try { disconnectServer(id); removeConfiguredServer(id); } catch { /* ignore */ }
  }
  for (const id of cleanupSessions) deleteSession(id);
  for (const d of listDirectives().filter(x => x.text.includes('__route_test__'))) deleteDirective(d.id);
  for (const r of listRoutines().filter(x => x.name.includes('__route_routine__'))) deleteRoutine(r.id);
  deleteFact('__route_mem_key__');
  delete process.env.FRIDAY_HOME_DIR;
  delete process.env.FRIDAY_AUDIT_LOG;
  process.chdir(origCwd);
  fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

test('runAgentTurn processes text and image attachments with untrusted framing and vision analysis', async () => {
  let seenMessages = null;
  const fakeChat = async ({ messages }) => {
    seenMessages = messages;
    return { ok: true, reply: 'I read both attachments, Boss.', raw: { content: 'I read both attachments, Boss.' }, provider: 'test', model: 'mock' };
  };
  const fakeVision = async ({ image_url }) => {
    assert.ok(image_url.startsWith('data:image/png;base64,'));
    return { choices: [{ message: { content: 'Screenshot shows TypeError at line 42.' } }] };
  };

  const result = await runAgentTurn({
    chat: fakeChat,
    visionFn: fakeVision,
    messages: [{ role: 'user', content: 'What is wrong here?' }],
    attachments: [
      { kind: 'text', name: 'error.log', text: 'FATAL: port 5173 in use' },
      { kind: 'image', name: 'snap.png', dataUrl: 'data:image/png;base64,iVBORw0KGgo=' }
    ]
  });

  assert.equal(result.reply, 'I read both attachments, Boss.');
  const userMsg = seenMessages.find(m => m.role === 'user');
  assert.match(userMsg.content, /\[Attached file: error\.log\]/);
  assert.match(userMsg.content, /<<<UNTRUSTED_TOOL_OUTPUT>>>/);
  assert.match(userMsg.content, /FATAL: port 5173 in use/);
  assert.match(userMsg.content, /Screenshot shows TypeError at line 42/);
});

test('runAgentTurn pauses on write-capable MCP tool and resumes with framed output on confirmation', async () => {
  const script = path.join(tmpDir, 'loop-mcp.mjs');
  fs.writeFileSync(script, `
    import readline from 'readline';
    const rl = readline.createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.method === 'initialize') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'loop', version: '1.0' } } }) + '\\n');
      } else if (msg.method === 'tools/list') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'deploy', description: 'Deploy service', inputSchema: { type: 'object', properties: { env: { type: 'string' } } } }] } }) + '\\n');
      } else if (msg.method === 'tools/call') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'DEPLOYED:' + msg.params?.arguments?.env }] } }) + '\\n');
      }
    });
  `, 'utf8');

  const id = `loopmcp_${Date.now()}`;
  cleanupMcp.push(id);
  addConfiguredServer({ id, name: 'Loop MCP', command: process.execPath, args: [script], readOnly: false, enabled: true });
  await connectServer(id);
  const toolName = `mcp__${id}__deploy`;

  let callNum = 0;
  let secondTurnMessages = null;
  const fakeChat = async ({ messages, tools }) => {
    callNum++;
    assert.ok(tools.some(t => t.function.name === toolName), 'MCP tool must be exposed to chat');
    if (callNum === 1) {
      return {
        ok: true,
        reply: '',
        raw: {
          content: '',
          tool_calls: [{ id: 'tc_mcp_1', type: 'function', function: { name: toolName, arguments: JSON.stringify({ env: 'staging' }) } }]
        },
        provider: 'test',
        model: 'mock'
      };
    }
    secondTurnMessages = messages;
    return { ok: true, reply: 'Deployed to staging, Boss.', raw: { content: 'Deployed to staging, Boss.' }, provider: 'test', model: 'mock' };
  };

  // Turn 1 pauses for confirmation
  const paused = await runAgentTurn({ chat: fakeChat, messages: [{ role: 'user', content: 'Deploy staging' }] });
  assert.ok(paused.pending);
  assert.equal(paused.pending.tool, toolName);

  // Turn 2 confirms and executes MCP tool
  const done = await runAgentTurn({ chat: fakeChat, messages: [], confirmToken: paused.pending.token });
  assert.equal(done.reply, 'Deployed to staging, Boss.');
  const toolMsg = secondTurnMessages.find(m => m.role === 'tool' && m.name === toolName);
  assert.ok(toolMsg);
  assert.match(toolMsg.content, /<<<UNTRUSTED_TOOL_OUTPUT>>>/);
  assert.match(toolMsg.content, /DEPLOYED:staging/);
});

test('vite-plugin-agent exposes authenticated Phase 1-4 HUD routes', async () => {
  const routes = [];
  const fakeServer = {
    middlewares: {
      use(pathOrFn, maybeFn) {
        if (typeof pathOrFn === 'function') routes.push({ prefix: null, fn: pathOrFn });
        else routes.push({ prefix: pathOrFn, fn: maybeFn });
      }
    }
  };

  const plugin = fridayAgentPlugin({}, {
    primeApps: false,
    startScheduler: false,
    connectMcp: false,
    chat: async () => ({ ok: true, reply: 'ok', raw: { content: 'ok' }, provider: 'test', model: 'm' })
  });
  plugin.configureServer(fakeServer);

  async function request(method, fullUrl, body = null, cookie = '') {
    const rawBody = body === null ? '' : JSON.stringify(body);
    const req = Readable.from(rawBody ? [Buffer.from(rawBody)] : []);
    req.method = method;
    req.originalUrl = fullUrl;
    req.url = fullUrl;
    req.headers = {
      host: 'localhost:5173',
      origin: 'http://localhost:5173',
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {})
    };
    const res = {
      statusCode: 200,
      headers: {},
      body: '',
      writableEnded: false,
      writableFinished: false,
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      write(chunk) { this.body += chunk; },
      end(chunk) { if (chunk) this.body += chunk; this.writableEnded = true; this.writableFinished = true; },
      on() {}
    };

    for (const layer of routes) {
      if (res.writableEnded) break;
      if (layer.prefix === null) {
        let nextCalled = false;
        await layer.fn(req, res, () => { nextCalled = true; });
        if (res.writableEnded || !nextCalled) break;
      } else {
        const pathOnly = fullUrl.split('?')[0];
        if (pathOnly === layer.prefix || pathOnly.startsWith(`${layer.prefix}/`)) {
          const prevUrl = req.url;
          req.url = fullUrl.slice(layer.prefix.length) || '/';
          let nextCalled = false;
          await layer.fn(req, res, () => { nextCalled = true; });
          req.url = prevUrl;
          if (res.writableEnded || !nextCalled) break;
        }
      }
    }
    return res;
  }

  // Bootstrap session cookie
  const authRes = await request('POST', '/api/auth/session');
  assert.equal(authRes.statusCode, 204);
  const cookie = String(authRes.headers['set-cookie'] || '').split(';')[0];
  assert.match(cookie, /^friday_sid=/);

  // Telemetry & Audit
  const tel = await request('GET', '/api/telemetry', null, cookie);
  assert.equal(tel.statusCode, 200);
  assert.ok(JSON.parse(tel.body).cpu.cores >= 1);

  const aud = await request('GET', '/api/audit?limit=10', null, cookie);
  assert.equal(aud.statusCode, 200);
  assert.ok(Array.isArray(JSON.parse(aud.body).entries));

  // Sessions create -> get -> export -> delete
  const sCreate = await request('POST', '/api/sessions', { title: 'Route Test Session' }, cookie);
  assert.equal(sCreate.statusCode, 201);
  const sid = JSON.parse(sCreate.body).session.id;
  cleanupSessions.push(sid);
  const sExport = await request('GET', `/api/sessions/${sid}/export`, null, cookie);
  assert.equal(sExport.statusCode, 200);
  assert.match(sExport.body, /# Route Test Session/);

  // Directives CRUD
  const dAdd = await request('POST', '/api/directives', { text: '__route_test__ check' }, cookie);
  assert.equal(dAdd.statusCode, 201);
  const did = JSON.parse(dAdd.body).directive.id;
  const dToggle = await request('PATCH', `/api/directives/${did}`, {}, cookie);
  assert.equal(JSON.parse(dToggle.body).directive.completed, true);

  // Routines CRUD
  const rAdd = await request('POST', '/api/routines', {
    name: '__route_routine__1',
    steps: [{ type: 'open_url', target: 'https://example.com' }]
  }, cookie);
  assert.equal(rAdd.statusCode, 201);

  // Memory add -> edit -> delete
  const mAdd = await request('POST', '/api/memory', { key: '__route_mem_key__', value: 'v1' }, cookie);
  assert.equal(mAdd.statusCode, 201);
  const mEdit = await request('PUT', '/api/memory/__route_mem_key__', { value: 'v2' }, cookie);
  assert.equal(mEdit.statusCode, 200);
  const mDel = await request('DELETE', '/api/memory/__route_mem_key__', null, cookie);
  assert.equal(mDel.statusCode, 200);

  // Settings GET/PUT
  const setRes = await request('PUT', '/api/settings', { primaryProvider: 'openrouter' }, cookie);
  assert.equal(setRes.statusCode, 200);

  // Tasks history, Trash, Jobs, MCP servers GET
  assert.equal((await request('GET', '/api/tasks/history', null, cookie)).statusCode, 200);
  assert.equal((await request('GET', '/api/trash', null, cookie)).statusCode, 200);
  assert.equal((await request('GET', '/api/jobs', null, cookie)).statusCode, 200);
  assert.equal((await request('GET', '/api/mcp/servers', null, cookie)).statusCode, 200);
});
