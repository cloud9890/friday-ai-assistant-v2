/* ==========================================================================
   F.R.I.D.A.Y. // AGENT PLUGIN (dev + preview server middleware)
   --------------------------------------------------------------------------
   Exposes the authenticated same-origin API surface for the Stark HUD:
     POST /api/agent                ReAct agent loop (streaming SSE + JSON)
     GET  /api/telemetry            Live host CPU / RAM / disk / network
     GET  /api/audit                Persisted JSONL policy audit log
     GET|PUT|DELETE /api/memory     Persistent fact & episode memory store
     GET|POST /api/tasks/*          Pending schedule, history, cancel, snooze
     CRUD /api/sessions/*           Multi-session chat persistence + export
     CRUD /api/directives/*         Server-backed tactical directives
     CRUD /api/routines/*           Named multi-step workflow presets
     /api/knowledge/*               Index (sync + async), search, watch, remove
     GET|POST /api/jobs/*           Background job queue & cancellation
     GET|PUT /api/settings          Non-secret runtime settings
     /api/mcp/servers/*             MCP server registry & lifecycle
     /api/trash/*                   Soft-trash inspection & restore
     GET  /api/notifications        Proactive toast delivery stream
   ========================================================================== */

import { createChat } from './server/lib/providers.js';
import { sendJson, sendBodyError, readJsonBody } from './server/lib/http-utils.js';
import { runAgentTurn } from './server/agent/loop.js';
import { primeStartAppsCache } from './server/lib/app-launcher.js';
import { installOriginGuard } from './server/middleware/origin-guard.js';
import { installApiAuth } from './server/middleware/api-auth.js';
import { allFacts, recentFacts, lastEpisodes, saveFact, deleteFact } from './server/memory/store.js';
import {
  startScheduler,
  stopScheduler,
  pendingJobs,
  cancelJob,
  snoozeJob,
  listJobHistory
} from './server/lib/scheduler.js';
import { runScheduledTask } from './server/lib/scheduled-task.js';
import { notify, listNotifications, latestNotificationId } from './server/lib/notify.js';
import {
  knowledgeStats,
  indexFolder,
  resolveIndexTarget,
  removeKnowledgeSource
} from './server/lib/knowledge.js';
import { watchFolder, unwatchFolder, watchedFolders, stopAllWatchers } from './server/lib/knowledge-watcher.js';
import { enqueueTask, listTasks as listBackgroundJobs, cancelTask as cancelBackgroundJob } from './server/lib/task-queue.js';
import { getHostTelemetry } from './server/lib/host-telemetry.js';
import { readAuditLog, auditEvent } from './server/security/audit.js';
import {
  listSessions,
  getSession,
  createSession,
  saveSession,
  appendToSession,
  deleteSession,
  exportSessionMarkdown
} from './server/lib/sessions.js';
import {
  listDirectives,
  addDirective,
  toggleDirective,
  deleteDirective,
  importDirectives
} from './server/lib/directives.js';
import { listRoutines, saveRoutine, deleteRoutine } from './server/lib/routines.js';
import { listTrash, emptyTrash } from './server/lib/trash.js';
import { loadSettings, saveSettings, applySettingsToEnv } from './server/lib/settings.js';
import {
  listConfiguredServers,
  addConfiguredServer,
  removeConfiguredServer,
  connectServer,
  disconnectServer,
  closeAllMcpServers,
  connectEnabledServers
} from './server/lib/mcp-client.js';
import { authorize, RISK } from './server/security/kernel.js';
import { policyHints, executeSkill } from './server/skills/registry.js';

const MAX_MESSAGES = 40;
const MAX_CONTENT_CHARS = 12000;
const MAX_AGENT_BODY_BYTES = 12_000_000;

/** Query params of a connect request, whatever the mount stripped. */
function queryOf(req) {
  const raw = String(req.originalUrl || req.url || '');
  const q = raw.indexOf('?');
  return new URLSearchParams(q === -1 ? '' : raw.slice(q + 1));
}

/** Path segments after the mount point, stripped of query string. */
function subPathSegments(req) {
  const raw = String(req.url || '/').split('?')[0];
  return raw
    .split('/')
    .filter(Boolean)
    .map(seg => {
      try { return decodeURIComponent(seg); } catch { return seg; }
    });
}

/** Only prior conversation turns travel from the browser, sanitised. */
function sanitizeHistory(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-MAX_MESSAGES)
    .map(m => ({ role: m.role, content: m.content.slice(0, MAX_CONTENT_CHARS) }));
}

function sanitizeAttachments(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw.slice(0, 5)) {
    if (!item || typeof item !== 'object') continue;
    const name = String(item.name || 'attachment').slice(0, 120);
    if (item.kind === 'image' && typeof item.dataUrl === 'string' && item.dataUrl.startsWith('data:image/')) {
      out.push({ kind: 'image', name, dataUrl: item.dataUrl.slice(0, 4_000_000) });
    } else if (typeof item.text === 'string' && item.text.trim()) {
      out.push({ kind: 'text', name, text: item.text.slice(0, 32_000) });
    }
  }
  return out;
}

/** A due job becomes a native toast + HUD notification + spoken line. */
function deliverReminder(job) {
  if (job.action && typeof job.action.skill === 'string') return runScheduledTask(job);
  return notify({ title: 'F.R.I.D.A.Y. REMINDER', body: job.text, speak: true, jobId: job.id });
}

/**
 * Runs a knowledge / trash capability through the SAME kernel the agent uses —
 * the endpoint never executes a skill the policy has not authorised.
 */
async function runAuthorisedSkill(name, args, res) {
  const hints = policyHints(name, args);
  const decision = authorize({ tool: name, args, actor: 'ui', ...hints });
  if (decision.decision !== 'allow' || decision.confirmation !== 'none') {
    return sendJson(res, 403, { error: decision.reason || 'denied by policy' });
  }
  try {
    const reply = await executeSkill(name, decision.clean || args, hints, {});
    return sendJson(res, 200, { reply: String(reply ?? '') });
  } catch (e) {
    return sendJson(res, 500, { error: e.message });
  }
}

export default function fridayAgentPlugin(env = {}, options = {}) {
  function currentChat() {
    return options.chat || createChat(applySettingsToEnv(env));
  }

  async function handleAgent(req, res) {
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });

    let body;
    try { body = await readJsonBody(req, MAX_AGENT_BODY_BYTES); } catch (e) { return sendBodyError(res, e); }

    const messages = sanitizeHistory(body.messages);
    if (messages.length === 0 && !body.confirmToken && !body.cancelToken) {
      return sendJson(res, 400, { error: 'messages array required' });
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });

    const attachments = sanitizeAttachments(body.attachments);
    const sessionId = typeof body.sessionId === 'string' && body.sessionId.trim() ? body.sessionId.trim() : null;
    const lastUserMessage = [...messages].reverse().find(m => m.role === 'user');

    const params = {
      chat: currentChat(),
      messages,
      attachments,
      signal: controller.signal,
      confirmToken: typeof body.confirmToken === 'string' ? body.confirmToken : null,
      cancelToken: typeof body.cancelToken === 'string' ? body.cancelToken : null,
      screenFrame: typeof body.screenFrame === 'string' && body.screenFrame.startsWith('data:image/')
        ? body.screenFrame.slice(0, 4_000_000) : null
    };

    const persistTurn = (result) => {
      if (!sessionId || !result?.reply || result.aborted) return;
      const toAppend = [];
      if (!params.confirmToken && !params.cancelToken && lastUserMessage) {
        toAppend.push({ role: 'user', content: lastUserMessage.content });
      }
      toAppend.push({ role: 'assistant', content: result.reply, actions: result.actions || [] });
      try { appendToSession(sessionId, toAppend); } catch { /* best-effort */ }
    };

    if (body.stream === true) {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      const send = (evt) => {
        if (res.writableEnded || res.destroyed) return;
        res.write(`data: ${JSON.stringify(evt)}\n\n`);
      };
      try {
        const result = await runAgentTurn({ ...params, onEvent: (evt) => send(evt) });
        persistTurn(result);
        send({ type: 'final', ...result });
      } catch (e) {
        send({ type: 'final', error: e.message });
      }
      if (!res.writableEnded && !res.destroyed) res.end();
      return;
    }

    try {
      const result = await runAgentTurn(params);
      persistTurn(result);
      return sendJson(res, 200, result);
    } catch (e) {
      return sendJson(res, 502, { error: e.message });
    }
  }

  function attach(server) {
    installOriginGuard(server);
    installApiAuth(server);
    if (options.primeApps !== false) primeStartAppsCache();
    if (options.startScheduler !== false) {
      startScheduler({ onFire: deliverReminder });
    }
    if (options.connectMcp !== false) {
      // Connect any enabled MCP servers lazily in the background so boot never blocks.
      connectEnabledServers().catch(() => {});
    }
    server.httpServer?.once('close', () => {
      stopScheduler();
      stopAllWatchers();
      closeAllMcpServers();
    });

    server.middlewares.use('/api/agent', handleAgent);

    // ---- Host telemetry (CPU / RAM / disk / network) ---------------------
    server.middlewares.use('/api/telemetry', async (req, res) => {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
      try {
        const data = await getHostTelemetry();
        return sendJson(res, 200, data);
      } catch (e) {
        return sendJson(res, 500, { error: e.message });
      }
    });

    // ---- Persisted Security Audit Log ------------------------------------
    server.middlewares.use('/api/audit', (req, res) => {
      if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
      const params = queryOf(req);
      const limit = Number(params.get('limit')) || 100;
      const decision = params.get('decision') || undefined;
      const tool = params.get('tool') || undefined;
      const entries = readAuditLog({ limit, decision, tool });
      return sendJson(res, 200, { entries, count: entries.length });
    });

    // ---- Memory Core (read + inline edit/delete) -------------------------
    server.middlewares.use('/api/memory', async (req, res) => {
      const segs = subPathSegments(req);
      if (segs.length === 0 && req.method === 'GET') {
        const facts = recentFacts(20);
        return sendJson(res, 200, {
          factsCount: allFacts().length,
          facts: facts.map(f => ({ key: f.key, value: f.value, updatedAt: f.updatedAt })),
          episodes: lastEpisodes(5).reverse()
        });
      }
      if (segs.length === 1 && req.method === 'PUT') {
        let body;
        try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
        const key = segs[0];
        const value = String(body.value ?? '').trim();
        if (!value) return sendJson(res, 400, { error: 'value is required' });
        const saved = saveFact(key, value);
        auditEvent({ actor: 'ui', tool: 'memory_edit', risk: RISK.LOW, decision: 'allow', target: key });
        return sendJson(res, 200, { ok: saved, key, value });
      }
      if (segs.length === 1 && req.method === 'DELETE') {
        const key = segs[0];
        const removed = deleteFact(key);
        auditEvent({ actor: 'ui', tool: 'memory_delete', risk: RISK.LOW, decision: 'allow', target: key });
        return sendJson(res, removed ? 200 : 404, { ok: removed, key });
      }
      if (segs.length === 0 && req.method === 'POST') {
        let body;
        try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
        const key = String(body.key || '').trim();
        const value = String(body.value || '').trim();
        if (!key || !value) return sendJson(res, 400, { error: 'key and value are required' });
        const saved = saveFact(key, value);
        auditEvent({ actor: 'ui', tool: 'memory_add', risk: RISK.LOW, decision: 'allow', target: key });
        return sendJson(res, 201, { ok: saved, key, value });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    // ---- Tasks / Scheduler (list, history, cancel, snooze) ---------------
    server.middlewares.use('/api/tasks', async (req, res) => {
      const segs = subPathSegments(req);
      if (segs.length === 0 && req.method === 'GET') {
        const pending = pendingJobs();
        return sendJson(res, 200, {
          count: pending.length,
          tasks: pending.map(j => ({
            id: j.id,
            text: j.text,
            at: j.at,
            kind: j.kind,
            recurrence: j.recurrence || null,
            skill: j.action?.skill || null
          }))
        });
      }
      if (segs[0] === 'history' && req.method === 'GET') {
        const limit = Number(queryOf(req).get('limit')) || 30;
        return sendJson(res, 200, { history: listJobHistory(limit) });
      }
      if (segs.length === 2 && segs[1] === 'cancel' && req.method === 'POST') {
        const cancelled = cancelJob(segs[0]);
        if (!cancelled) return sendJson(res, 404, { error: 'Task not found or already completed' });
        auditEvent({ actor: 'ui', tool: 'cancel_task', risk: RISK.LOW, decision: 'allow', target: cancelled.id });
        return sendJson(res, 200, { ok: true, task: cancelled });
      }
      if (segs.length === 2 && segs[1] === 'snooze' && req.method === 'POST') {
        let body = {};
        try { body = await readJsonBody(req); } catch { /* empty body -> default 10m */ }
        const minutes = Number(body.minutes) > 0 ? Math.min(Number(body.minutes), 1440) : 10;
        const snoozed = snoozeJob(segs[0], minutes);
        if (!snoozed) return sendJson(res, 404, { error: 'Task not found' });
        auditEvent({ actor: 'ui', tool: 'snooze_task', risk: RISK.LOW, decision: 'allow', target: snoozed.id });
        return sendJson(res, 200, { ok: true, task: snoozed });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    // ---- Persistent Chat Sessions + Markdown Export ----------------------
    server.middlewares.use('/api/sessions', async (req, res) => {
      const segs = subPathSegments(req);
      if (segs.length === 0 && req.method === 'GET') {
        return sendJson(res, 200, { sessions: listSessions() });
      }
      if (segs.length === 0 && req.method === 'POST') {
        let body = {};
        try { body = await readJsonBody(req); } catch { /* optional title */ }
        const s = createSession({ title: body.title });
        return sendJson(res, 201, { session: s });
      }
      if (segs.length === 1 && req.method === 'GET') {
        const s = getSession(segs[0]);
        if (!s) return sendJson(res, 404, { error: 'Session not found' });
        return sendJson(res, 200, { session: s });
      }
      if (segs.length === 1 && req.method === 'PUT') {
        let body;
        try { body = await readJsonBody(req, 4_000_000); } catch (e) { return sendBodyError(res, e); }
        const existing = getSession(segs[0]);
        if (!existing) return sendJson(res, 404, { error: 'Session not found' });
        const updated = saveSession({
          ...existing,
          title: typeof body.title === 'string' && body.title.trim() ? body.title.trim() : existing.title,
          messages: Array.isArray(body.messages) ? body.messages : existing.messages
        });
        return sendJson(res, 200, { session: updated });
      }
      if (segs.length === 1 && req.method === 'DELETE') {
        const ok = deleteSession(segs[0]);
        return sendJson(res, ok ? 200 : 404, { ok });
      }
      if (segs.length === 2 && segs[1] === 'export' && req.method === 'GET') {
        const md = exportSessionMarkdown(segs[0]);
        if (md === null) return sendJson(res, 404, { error: 'Session not found' });
        res.statusCode = 200;
        res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${segs[0].replace(/[^a-zA-Z0-9_-]/g, '')}.md"`);
        res.setHeader('Cache-Control', 'no-store');
        res.end(md);
        return;
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    // ---- Server-backed Tactical Directives -------------------------------
    server.middlewares.use('/api/directives', async (req, res) => {
      const segs = subPathSegments(req);
      if (segs.length === 0 && req.method === 'GET') {
        return sendJson(res, 200, { directives: listDirectives() });
      }
      if (segs.length === 0 && req.method === 'POST') {
        let body;
        try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
        if (Array.isArray(body.import)) {
          const directives = importDirectives(body.import);
          return sendJson(res, 200, { ok: true, directives });
        }
        const item = addDirective(body.text, { priority: body.priority });
        if (!item) return sendJson(res, 400, { error: 'Directive text is required' });
        return sendJson(res, 201, { ok: true, directive: item });
      }
      if (segs.length === 1 && (req.method === 'PATCH' || req.method === 'PUT')) {
        let body = {};
        try { body = await readJsonBody(req); } catch { /* empty = flip */ }
        const forced = typeof body.completed === 'boolean'
          ? body.completed
          : (typeof body.done === 'boolean' ? body.done : null);
        const item = toggleDirective(segs[0], forced);
        if (!item) return sendJson(res, 404, { error: 'Directive not found' });
        return sendJson(res, 200, { ok: true, directive: item });
      }
      if (segs.length === 1 && req.method === 'DELETE') {
        const removed = deleteDirective(segs[0]);
        return sendJson(res, removed ? 200 : 404, { ok: Boolean(removed) });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    // ---- Named Multi-Step Routines ---------------------------------------
    server.middlewares.use('/api/routines', async (req, res) => {
      const segs = subPathSegments(req);
      if (segs.length === 0 && req.method === 'GET') {
        return sendJson(res, 200, { routines: listRoutines() });
      }
      if (segs.length === 0 && req.method === 'POST') {
        let body;
        try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
        const saved = saveRoutine(body);
        if (!saved.ok) return sendJson(res, 400, { error: saved.error });
        return sendJson(res, 201, { ok: true, routine: saved.routine });
      }
      if (segs.length === 1 && req.method === 'DELETE') {
        const removed = deleteRoutine(segs[0]);
        return sendJson(res, removed ? 200 : 404, { ok: Boolean(removed) });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    // ---- Knowledge Base (stats, sync index, async index, search, watch, remove) --
    server.middlewares.use('/api/knowledge/stats', (req, res) => {
      try {
        sendJson(res, 200, { ...knowledgeStats(), watched: watchedFolders() });
      } catch (e) {
        sendJson(res, 500, { error: e.message });
      }
    });

    server.middlewares.use('/api/knowledge/index-async', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
      let body;
      try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
      const target = body.path || 'documents';
      const visionOcr = Boolean(body.visionOcr);
      const hints = policyHints('index_folder', { path: target });
      const decision = authorize({ tool: 'index_folder', args: { path: target }, actor: 'ui', ...hints });
      if (decision.decision !== 'allow' || decision.confirmation !== 'none') {
        return sendJson(res, 403, { error: decision.reason || 'denied by policy' });
      }
      const root = hints.__targetPath || resolveIndexTarget(target);
      const job = enqueueTask({
        kind: 'index_folder',
        label: `Index ${target}`,
        run: ({ setProgress, signal }) => indexFolder({
          root,
          visionOcr,
          signal,
          onProgress: (p) => setProgress(p.done, p.total, p.message)
        })
      });
      return sendJson(res, 202, { ok: true, job });
    });

    server.middlewares.use('/api/knowledge/index', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
      let body;
      try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
      return runAuthorisedSkill('index_folder', { path: body.path || 'documents' }, res);
    });

    server.middlewares.use('/api/knowledge/search', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
      let body;
      try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
      return runAuthorisedSkill('search_knowledge', { query: body.query, topK: body.topK }, res);
    });

    server.middlewares.use('/api/knowledge/watch', async (req, res) => {
      if (req.method === 'GET') {
        return sendJson(res, 200, { watched: watchedFolders() });
      }
      let body;
      try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
      const target = String(body.path || 'documents').trim();
      if (req.method === 'DELETE') {
        const resolved = resolveIndexTarget(target);
        const ok = resolved ? unwatchFolder(resolved) : false;
        return sendJson(res, 200, { ok, watched: watchedFolders() });
      }
      if (req.method === 'POST') {
        const hints = policyHints('index_folder', { path: target });
        const decision = authorize({ tool: 'index_folder', args: { path: target }, actor: 'ui', ...hints });
        if (decision.decision !== 'allow' || decision.confirmation !== 'none') {
          return sendJson(res, 403, { error: decision.reason || 'denied by policy' });
        }
        const root = hints.__targetPath || resolveIndexTarget(target);
        const result = watchFolder(root);
        if (!result.ok) return sendJson(res, 400, { error: result.reason });
        return sendJson(res, 200, { ok: true, root: result.root, watched: watchedFolders() });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    server.middlewares.use('/api/knowledge/remove', async (req, res) => {
      if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' });
      let body;
      try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
      const result = removeKnowledgeSource(body.path);
      if (!result.ok) return sendJson(res, 400, { error: result.error });
      auditEvent({ actor: 'ui', tool: 'knowledge_remove', risk: RISK.LOW, decision: 'allow', target: result.path });
      return sendJson(res, 200, result);
    });

    // ---- Background Jobs Queue -------------------------------------------
    server.middlewares.use('/api/jobs', (req, res) => {
      const segs = subPathSegments(req);
      if (segs.length === 0 && req.method === 'GET') {
        return sendJson(res, 200, { jobs: listBackgroundJobs() });
      }
      if (segs.length === 2 && segs[1] === 'cancel' && req.method === 'POST') {
        const ok = cancelBackgroundJob(segs[0]);
        return sendJson(res, ok ? 200 : 404, { ok });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    // ---- Non-Secret Runtime Settings -------------------------------------
    server.middlewares.use('/api/settings', async (req, res) => {
      if (req.method === 'GET') {
        return sendJson(res, 200, { settings: loadSettings() });
      }
      if (req.method === 'PUT') {
        let body;
        try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
        const saved = saveSettings(body);
        auditEvent({ actor: 'ui', tool: 'settings_update', risk: RISK.LOW, decision: 'allow' });
        return sendJson(res, 200, { ok: true, settings: saved });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    // ---- MCP Servers Registry & Lifecycle --------------------------------
    server.middlewares.use('/api/mcp/servers', async (req, res) => {
      const segs = subPathSegments(req);
      if (segs.length === 0 && req.method === 'GET') {
        return sendJson(res, 200, { servers: listConfiguredServers() });
      }
      if (segs.length === 0 && req.method === 'POST') {
        let body;
        try { body = await readJsonBody(req); } catch (e) { return sendBodyError(res, e); }
        const added = addConfiguredServer(body);
        if (!added.ok) return sendJson(res, 400, { error: added.error });
        const spec = added.server;
        auditEvent({ actor: 'ui', tool: 'mcp_add_server', risk: RISK.MEDIUM, decision: 'allow', target: spec.id });
        let connectResult = null;
        if (spec.enabled) {
          connectResult = await connectServer(spec.id);
        }
        return sendJson(res, 201, { ok: true, server: spec, connect: connectResult, servers: listConfiguredServers() });
      }
      if (segs.length === 1 && req.method === 'DELETE') {
        const ok = removeConfiguredServer(segs[0]);
        auditEvent({ actor: 'ui', tool: 'mcp_remove_server', risk: RISK.LOW, decision: 'allow', target: segs[0] });
        return sendJson(res, ok ? 200 : 404, { ok, servers: listConfiguredServers() });
      }
      if (segs.length === 2 && segs[1] === 'connect' && req.method === 'POST') {
        try {
          const result = await connectServer(segs[0]);
          return sendJson(res, 200, { ok: true, ...result, servers: listConfiguredServers() });
        } catch (e) {
          return sendJson(res, 502, { error: e.message, servers: listConfiguredServers() });
        }
      }
      if (segs.length === 2 && segs[1] === 'disconnect' && req.method === 'POST') {
        const ok = disconnectServer(segs[0]);
        return sendJson(res, 200, { ok, servers: listConfiguredServers() });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    // ---- Soft-Trash Inspection & Restore ---------------------------------
    server.middlewares.use('/api/trash', async (req, res) => {
      const segs = subPathSegments(req);
      if (segs.length === 0 && req.method === 'GET') {
        return sendJson(res, 200, { items: listTrash() });
      }
      if (segs.length === 2 && segs[1] === 'restore' && req.method === 'POST') {
        return runAuthorisedSkill('restore_deleted_file', { target: segs[0] }, res);
      }
      if (segs.length === 0 && req.method === 'DELETE') {
        const removed = emptyTrash();
        auditEvent({ actor: 'ui', tool: 'empty_trash', risk: RISK.HIGH, decision: 'allow', target: `${removed} items` });
        return sendJson(res, 200, { ok: true, removed });
      }
      return sendJson(res, 405, { error: 'Method not allowed' });
    });

    // ---- Proactive Notification Stream -----------------------------------
    server.middlewares.use('/api/notifications', (req, res) => {
      const params = queryOf(req);
      const since = params.get('since');
      if (since === null) return sendJson(res, 200, { latestId: latestNotificationId(), notifications: [] });
      return sendJson(res, 200, {
        latestId: latestNotificationId(),
        notifications: listNotifications({ sinceId: Number(since) })
      });
    });
  }

  return {
    name: 'friday-agent',
    configureServer(server) { attach(server); },
    configurePreviewServer(server) { attach(server); }
  };
}
