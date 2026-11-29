/* ==========================================================================
   F.R.I.D.A.Y. // ROUTES — WORKSPACE STATE
   Sessions (/api/sessions), Directives (/api/directives), Routines
   (/api/routines), and Long-Term Memory (/api/memory).
   ========================================================================== */

import { sendJson, sendBodyError, readJsonBody } from '../lib/http-utils.js';
import { allFacts, recentFacts, lastEpisodes, saveFact, deleteFact } from '../memory/store.js';
import { auditEvent } from '../security/audit.js';
import { RISK } from '../security/kernel.js';
import {
  listSessions, getSession, createSession, saveSession, deleteSession, exportSessionMarkdown
} from '../lib/sessions.js';
import {
  listDirectives, addDirective, toggleDirective, deleteDirective, importDirectives
} from '../lib/directives.js';
import { listRoutines, saveRoutine, deleteRoutine } from '../lib/routines.js';
import { subPathSegments } from './route-utils.js';

export function registerWorkspaceRoutes(server) {
  // ---- Memory Core (read + inline add/edit/delete) -----------------------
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

  // ---- Persistent Chat Sessions + Markdown Export ------------------------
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

  // ---- Server-backed Tactical Directives ---------------------------------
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

  // ---- Named Multi-Step Routines -----------------------------------------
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
}
