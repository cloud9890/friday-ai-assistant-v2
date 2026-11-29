/* ==========================================================================
   F.R.I.D.A.Y. // ROUTES — AGENT SSE & TURN EXECUTION (/api/agent)
   ========================================================================== */

import { sendJson, sendBodyError, readJsonBody } from '../lib/http-utils.js';
import { runAgentTurn } from '../agent/loop.js';
import { appendToSession } from '../lib/sessions.js';

const MAX_MESSAGES = 40;
const MAX_CONTENT_CHARS = 12000;
const MAX_AGENT_BODY_BYTES = 12_000_000;

/** Only prior user/assistant conversation turns travel from the browser, sanitized. */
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

export function registerAgentRoute(server, getChat) {
  server.middlewares.use('/api/agent', async (req, res) => {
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
      chat: getChat(),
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
  });
}
