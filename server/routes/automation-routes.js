/* ==========================================================================
   F.R.I.D.A.Y. // ROUTES — AUTOMATION, KNOWLEDGE & NOTIFICATIONS
   Scheduled tasks (/api/tasks), background jobs (/api/jobs), knowledge base
   (/api/knowledge/*), and proactive notifications (/api/notifications).
   ========================================================================== */

import { sendJson, sendBodyError, readJsonBody } from '../lib/http-utils.js';
import { pendingJobs, cancelJob, snoozeJob, listJobHistory } from '../lib/scheduler.js';
import { listNotifications, latestNotificationId } from '../lib/notify.js';
import {
  knowledgeStats, indexFolder, resolveIndexTarget, removeKnowledgeSource
} from '../lib/knowledge.js';
import { watchFolder, unwatchFolder, watchedFolders } from '../lib/knowledge-watcher.js';
import {
  enqueueTask, listTasks as listBackgroundJobs, cancelTask as cancelBackgroundJob
} from '../lib/task-queue.js';
import { auditEvent } from '../security/audit.js';
import { authorize, RISK } from '../security/kernel.js';
import { policyHints } from '../skills/registry.js';
import { queryOf, subPathSegments, runAuthorisedSkill } from './route-utils.js';

export function registerAutomationRoutes(server) {
  // ---- Tasks / Scheduler (list, history, cancel, snooze) -----------------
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

  // ---- Knowledge Base (stats, sync/async index, search, watch, remove) ---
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

  // ---- Background Jobs Queue ---------------------------------------------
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

  // ---- Proactive Notification Stream -------------------------------------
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
