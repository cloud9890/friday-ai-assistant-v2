/* ==========================================================================
   F.R.I.D.A.Y. // ROUTES — SYSTEM, AUDIT, SETTINGS, MCP & SOFT-TRASH
   Host telemetry (/api/telemetry), audit log (/api/audit), runtime settings
   (/api/settings), MCP servers (/api/mcp/servers), and trash (/api/trash).
   ========================================================================== */

import { sendJson, sendBodyError, readJsonBody } from '../lib/http-utils.js';
import { getHostTelemetry } from '../lib/host-telemetry.js';
import { readAuditLog, auditEvent } from '../security/audit.js';
import { RISK } from '../security/kernel.js';
import { listTrash, emptyTrash } from '../lib/trash.js';
import { loadSettings, saveSettings } from '../lib/settings.js';
import {
  listConfiguredServers, addConfiguredServer, removeConfiguredServer,
  connectServer, disconnectServer
} from '../lib/mcp-client.js';
import { queryOf, subPathSegments, runAuthorisedSkill } from './route-utils.js';

export function registerSystemRoutes(server) {
  // ---- Host Telemetry (CPU / RAM / disk / uptime) ------------------------
  server.middlewares.use('/api/telemetry', async (req, res) => {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
    try {
      const data = await getHostTelemetry();
      return sendJson(res, 200, data);
    } catch (e) {
      return sendJson(res, 500, { error: e.message });
    }
  });

  // ---- Persisted Security Audit Log --------------------------------------
  server.middlewares.use('/api/audit', (req, res) => {
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'Method not allowed' });
    const params = queryOf(req);
    const limit = Number(params.get('limit')) || 100;
    const decision = params.get('decision') || undefined;
    const tool = params.get('tool') || undefined;
    const entries = readAuditLog({ limit, decision, tool });
    return sendJson(res, 200, { entries, count: entries.length });
  });

  // ---- Non-Secret Runtime Settings ---------------------------------------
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

  // ---- MCP Servers Registry & Lifecycle ----------------------------------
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
      const connectResult = spec.enabled ? await connectServer(spec.id) : null;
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

  // ---- Soft-Trash Inspection & Restore -----------------------------------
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
}
