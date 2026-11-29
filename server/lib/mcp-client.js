/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — MCP (MODEL CONTEXT PROTOCOL) CLIENT BRIDGE
   Connects local stdio MCP servers configured in data/mcp-servers.json using
   JSON-RPC 2.0 (Content-Length or newline-delimited JSON framing).
   SECURITY:
     - Spawns configured executables directly with shell: false
     - Rejects shell executables (cmd, powershell, bash, sh, wsl, etc.)
     - Every discovered tool is exposed as mcp__<server>__<tool> and MUST pass
       through FRIDAY's central Policy Kernel (PERMISSION.MCP_CALL) + audit
       trail + untrusted-output framing before execution.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import crypto from 'crypto';
import { DENY_VERBS } from '../security/command-policy.js';

const RPC_TIMEOUT_MS = 20000;
const NAME_RE = /^[a-zA-Z0-9_-]{1,40}$/;

const activeConnections = new Map(); // serverName -> McpConnection

function configFile() {
  return path.join(process.cwd(), 'data', 'mcp-servers.json');
}

function loadConfig() {
  try {
    const parsed = JSON.parse(fs.readFileSync(configFile(), 'utf8'));
    return { servers: Array.isArray(parsed.servers) ? parsed.servers : [] };
  } catch {
    return { servers: [] };
  }
}

function persistConfig(cfg) {
  const file = configFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

/** Validates an MCP server entry before storing or spawning. */
export function validateServerSpec(spec) {
  if (!spec || typeof spec !== 'object') return { ok: false, error: 'Server config must be an object' };
  const rawId = String(spec.id || spec.name || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  if (!NAME_RE.test(rawId)) {
    return { ok: false, error: 'Server ID/name must produce 1-40 alphanumeric, dash, or underscore characters' };
  }
  const displayName = String(spec.name || rawId).trim().slice(0, 80) || rawId;
  const command = String(spec.command || '').trim();
  if (!command || /[\r\n\0]/.test(command)) return { ok: false, error: 'command is required' };
  const base = path.basename(command).toLowerCase().replace(/\.(exe|cmd|bat|ps1|com)$/i, '');
  if (DENY_VERBS.has(base)) {
    return { ok: false, error: `Refusing to launch disallowed command "${base}" as an MCP server` };
  }
  const args = Array.isArray(spec.args) ? spec.args.map(a => String(a)) : [];
  if (args.some(a => a.includes('\0'))) return { ok: false, error: 'args must not contain NUL bytes' };
  const env = (spec.env && typeof spec.env === 'object' && !Array.isArray(spec.env))
    ? Object.fromEntries(Object.entries(spec.env).map(([k, v]) => [String(k), String(v)]))
    : {};
  return {
    ok: true,
    spec: {
      id: rawId,
      name: displayName,
      command,
      args,
      env,
      enabled: spec.enabled !== false,
      readOnly: Boolean(spec.readOnly)
    }
  };
}

class StdioMcpConnection {
  constructor(spec, { spawnImpl = spawn } = {}) {
    this.spec = spec;
    this.spawnImpl = spawnImpl;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = '';
    this.tools = [];
    this.status = 'disconnected';
    this.lastError = null;
  }

  async connect() {
    this.status = 'connecting';
    this.lastError = null;
    this.proc = this.spawnImpl(this.spec.command, this.spec.args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      env: { ...process.env, ...this.spec.env }
    });

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => this._onData(chunk));
    this.proc.stderr.on('data', (d) => {
      const msg = String(d || '').trim();
      if (msg) this.lastError = msg.slice(0, 200);
    });
    this.proc.on('error', (err) => {
      this.status = 'error';
      this.lastError = err.message;
      this._rejectAll(err);
    });
    this.proc.on('exit', (code) => {
      this.status = 'disconnected';
      this._rejectAll(new Error(`MCP server "${this.spec.name}" exited (code ${code})`));
    });

    await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'friday-ai-assistant', version: '1.0.0' }
    });
    this.notify('notifications/initialized', {});

    const listed = await this.request('tools/list', {});
    this.tools = Array.isArray(listed?.tools) ? listed.tools : [];
    this.status = 'connected';
    return this.tools;
  }

  _onData(chunk) {
    this.buffer += chunk;
    // Support newline-delimited JSON-RPC (standard MCP stdio transport)
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('Content-Length:')) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject, timer } = this.pending.get(msg.id);
        clearTimeout(timer);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    }
  }

  _rejectAll(err) {
    for (const [id, p] of this.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(err);
      this.pending.delete(id);
    }
  }

  notify(method, params) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) return;
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  }

  request(method, params, timeoutMs = RPC_TIMEOUT_MS) {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      return Promise.reject(new Error(`MCP server "${this.spec.name}" is not running`));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  }

  async callTool(toolName, args = {}) {
    const res = await this.request('tools/call', { name: toolName, arguments: args });
    const content = Array.isArray(res?.content) ? res.content : [];
    const text = content
      .map(c => (c.type === 'text' ? c.text : JSON.stringify(c)))
      .join('\n')
      .trim();
    return {
      isError: Boolean(res?.isError),
      text: text || JSON.stringify(res ?? {})
    };
  }

  close() {
    this._rejectAll(new Error('MCP server closed'));
    try { if (this.proc && !this.proc.killed) this.proc.kill(); } catch {}
    this.proc = null;
    this.status = 'disconnected';
  }
}

export function parseMcpToolName(qualifiedName) {
  const m = /^mcp__([a-zA-Z0-9_-]+)__(.+)$/.exec(String(qualifiedName || ''));
  if (!m) return null;
  return { server: m[1], tool: m[2] };
}

export function listConfiguredServers() {
  const { servers } = loadConfig();
  return servers.map(s => {
    const key = s.id || s.name;
    const conn = activeConnections.get(key);
    return {
      id: key,
      name: s.name || key,
      command: s.command,
      args: s.args,
      enabled: s.enabled !== false,
      readOnly: Boolean(s.readOnly),
      connected: Boolean(conn && conn.status === 'connected'),
      toolCount: conn ? conn.tools.length : 0,
      status: conn ? conn.status : 'disconnected',
      lastError: conn ? conn.lastError : null,
      tools: conn ? conn.tools.map(t => ({ name: t.name, description: t.description || '' })) : []
    };
  });
}

export function addConfiguredServer(spec) {
  const check = validateServerSpec(spec);
  if (!check.ok) return check;
  const cfg = loadConfig();
  const key = check.spec.id;
  const idx = cfg.servers.findIndex(s => (s.id || s.name) === key);
  if (idx === -1) cfg.servers.push(check.spec);
  else cfg.servers[idx] = check.spec;
  persistConfig(cfg);
  return { ok: true, server: check.spec };
}

export function removeConfiguredServer(idOrName) {
  const key = String(idOrName || '').trim();
  disconnectServer(key);
  const cfg = loadConfig();
  const before = cfg.servers.length;
  cfg.servers = cfg.servers.filter(s => (s.id || s.name) !== key && s.name !== key);
  if (cfg.servers.length === before) return false;
  persistConfig(cfg);
  return true;
}

export async function connectServer(idOrName, opts = {}) {
  const key = String(idOrName || '').trim();
  const cfg = loadConfig();
  const spec = cfg.servers.find(s => (s.id || s.name) === key || s.name === key);
  if (!spec) return { ok: false, error: `Unknown MCP server "${key}"` };
  const valid = validateServerSpec(spec);
  if (!valid.ok) return valid;

  const serverId = valid.spec.id;
  disconnectServer(serverId);
  const conn = new StdioMcpConnection(valid.spec, opts);
  activeConnections.set(serverId, conn);
  try {
    const tools = await conn.connect();
    return { ok: true, id: serverId, name: valid.spec.name, tools };
  } catch (e) {
    conn.close();
    conn.status = 'error';
    conn.lastError = e.message;
    return { ok: false, error: e.message };
  }
}

export function disconnectServer(idOrName) {
  const key = String(idOrName || '').trim();
  const conn = activeConnections.get(key);
  if (!conn) return false;
  conn.close();
  activeConnections.delete(key);
  return true;
}

export function closeAllMcpServers() {
  for (const key of [...activeConnections.keys()]) disconnectServer(key);
}

/** Returns OpenAI function-calling descriptors for every tool on connected MCP servers. */
export function getMcpOpenAITools() {
  const out = [];
  for (const [serverId, conn] of activeConnections.entries()) {
    if (conn.status !== 'connected') continue;
    for (const t of conn.tools) {
      out.push({
        type: 'function',
        function: {
          name: `mcp__${serverId}__${t.name}`,
          description: `[MCP:${conn.spec.name}] ${t.description || t.name}`,
          parameters: (t.inputSchema && typeof t.inputSchema === 'object')
            ? t.inputSchema
            : { type: 'object', properties: {} }
        }
      });
    }
  }
  return out;
}

export function getMcpServerSpec(serverId) {
  const conn = activeConnections.get(serverId);
  return conn ? conn.spec : null;
}

export async function invokeMcpTool(qualifiedName, args = {}) {
  const parsed = parseMcpToolName(qualifiedName);
  if (!parsed) throw new Error(`Invalid MCP tool name: ${qualifiedName}`);
  const conn = activeConnections.get(parsed.server);
  if (!conn || conn.status !== 'connected') {
    throw new Error(`MCP server "${parsed.server}" is not connected`);
  }
  return conn.callTool(parsed.tool, args);
}

/** Connects all enabled servers in data/mcp-servers.json (best effort). */
export async function connectEnabledServers() {
  const { servers } = loadConfig();
  const results = [];
  for (const s of servers) {
    if (s.enabled === false) continue;
    results.push(await connectServer(s.id || s.name));
  }
  return results;
}

export { StdioMcpConnection };
