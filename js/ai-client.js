/* ==========================================================================
   F.R.I.D.A.Y. // AI CLIENT (browser side)
   Thin, secret-free wrapper around the same-origin AI proxy routes.
   ========================================================================== */

function combineSignal(signal, timeoutMs) {
  const hasTimeout = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function';
  const timeoutSignal = hasTimeout ? AbortSignal.timeout(timeoutMs) : null;
  if (signal && timeoutSignal && typeof AbortSignal.any === 'function') {
    return AbortSignal.any([signal, timeoutSignal]);
  }
  return signal || timeoutSignal || undefined;
}

/**
 * Same-origin API fetch with automatic one-shot session cookie recovery on 401
 * (e.g. after a dev-server restart or after the 12-hour cookie expires).
 */
export async function apiFetch(path, init = {}, { fetchImpl = globalThis.fetch } = {}) {
  let res = await fetchImpl(path, init);
  if (res.status === 401 && path !== '/api/auth/session') {
    const authRes = await fetchImpl('/api/auth/session', { method: 'POST', signal: init.signal }).catch(() => null);
    if (authRes && (authRes.ok || authRes.status === 204)) {
      res = await fetchImpl(path, init);
    }
  }
  return res;
}

async function postJson(path, payload, { signal, timeoutMs = 30000, fetchImpl = globalThis.fetch } = {}) {
  return apiFetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: combineSignal(signal, timeoutMs)
  }, { fetchImpl });
}

/**
 * Send a conversation to the AI proxy and resolve with the reply plus the
 * provider that served it. Flow is CLOUD FIRST: the cloud provider (OpenRouter)
 * runs first and the proxy automatically falls back to the local Ollama model
 * when the cloud link fails, times out, or is unconfigured.
 * @param {Array<{role: string, content: string}>} messages
 * @returns {Promise<{reply: string, provider: string, model: string, fallback: boolean}>}
 */
export async function askFriday(messages, { signal, maxTokens = 800, temperature = 0.6, fetchImpl = globalThis.fetch } = {}) {
  const res = await postJson('/api/chat', { messages, max_tokens: maxTokens, temperature }, { signal, timeoutMs: 45000, fetchImpl });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `AI proxy HTTP ${res.status}`);
  if (!data.reply) throw new Error('AI proxy returned an empty reply');
  return {
    reply: data.reply,
    provider: data.provider || 'unknown',
    model: data.model || '',
    fallback: Boolean(data.fallback)
  };
}

/**
 * Run one agentic turn with live streaming: text deltas, tool-start events
 * and the final result arrive over server-sent events as they happen.
 * Pass screenFrame (a JPEG data URL) while screen sharing is enabled so the
 * analyze_screen skill can see the display.
 * @returns {Promise<{reply?, provider?, model?, actions?, pending?}>}
 */
export async function runAgent(messages, {
  signal,
  confirmToken = null,
  cancelToken = null,
  screenFrame = null,
  attachments = null,
  sessionId = null,
  onEvent = null,
  fetchImpl = globalThis.fetch
} = {}) {
  const payload = { messages, confirmToken, cancelToken, screenFrame, stream: Boolean(onEvent) };
  if (Array.isArray(attachments) && attachments.length) payload.attachments = attachments;
  if (sessionId) payload.sessionId = sessionId;
  const res = await postJson(
    '/api/agent',
    payload,
    { signal, timeoutMs: 180000, fetchImpl }
  );
  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    throw new Error(errData.error || `Agent HTTP ${res.status}`);
  }

  // Non-streaming turn: one JSON payload.
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    const data = await res.json();
    if (data && data.error) throw new Error(data.error);
    return data;
  }

  // SSE stream: collect events until the final one.
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let final = null;

  const consumePart = (part) => {
    const line = part.trim();
    if (!line.startsWith('data:')) return;
    let evt;
    try { evt = JSON.parse(line.slice(5).trim()); } catch { return; }
    if (evt.type === 'final') final = evt;
    else if (onEvent) onEvent(evt);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) consumePart(part);
  }
  buffer += decoder.decode();
  if (buffer.trim()) consumePart(buffer);

  if (!final) throw new Error('Agent stream ended without a final result');
  if (final.error) throw new Error(final.error);
  return final;
}

/** Probe the proxy for provider configuration and round-trip latency. */
export async function checkHealth({ signal, fetchImpl = globalThis.fetch } = {}) {
  const started = (typeof performance !== 'undefined' ? performance.now() : Date.now());
  try {
    const res = await fetchImpl('/api/health', { signal });
    const latencyMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started);
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, latencyMs, ...data };
  } catch (e) {
    const latencyMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started);
    return { ok: false, latencyMs, error: e.message };
  }
}

/** Request synthesized speech audio; resolves with an audio Blob. */
export async function synthesizeSpeech(text, { signal, fetchImpl = globalThis.fetch } = {}) {
  const res = await postJson('/api/tts', { text }, { signal, timeoutMs: 30000, fetchImpl });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `TTS proxy HTTP ${res.status}`);
  }
  return await res.blob();
}

async function apiJson(path, method = 'GET', body = undefined) {
  const init = { method };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const res = await apiFetch(path, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

export const fetchTelemetry = () => apiJson('/api/telemetry');
export const fetchAudit = ({ limit = 50, decision = '' } = {}) => {
  const qs = new URLSearchParams({ limit: String(limit) });
  if (decision) qs.set('decision', decision);
  return apiJson(`/api/audit?${qs.toString()}`);
};

export const fetchSessions = () => apiJson('/api/sessions');
export const createSessionApi = (title = '') => apiJson('/api/sessions', 'POST', { title });
export const fetchSessionApi = (id) => apiJson(`/api/sessions/${encodeURIComponent(id)}`);
export const deleteSessionApi = (id) => apiJson(`/api/sessions/${encodeURIComponent(id)}`, 'DELETE');
export const exportSessionUrl = (id) => `/api/sessions/${encodeURIComponent(id)}/export`;

export const fetchDirectivesApi = () => apiJson('/api/directives');
export const addDirectiveApi = (text) => apiJson('/api/directives', 'POST', { text });
export const importDirectivesApi = (items) => apiJson('/api/directives', 'POST', { import: items });
export const toggleDirectiveApi = (id) => apiJson(`/api/directives/${encodeURIComponent(id)}`, 'PATCH', {});
export const deleteDirectiveApi = (id) => apiJson(`/api/directives/${encodeURIComponent(id)}`, 'DELETE');

export const fetchRoutinesApi = () => apiJson('/api/routines');
export const saveRoutineApi = (routine) => apiJson('/api/routines', 'POST', routine);
export const deleteRoutineApi = (id) => apiJson(`/api/routines/${encodeURIComponent(id)}`, 'DELETE');

export const addMemoryFactApi = (key, value) => apiJson('/api/memory', 'POST', { key, value });
export const updateMemoryFactApi = (key, value) => apiJson(`/api/memory/${encodeURIComponent(key)}`, 'PUT', { value });
export const deleteMemoryFactApi = (key) => apiJson(`/api/memory/${encodeURIComponent(key)}`, 'DELETE');

export const cancelTaskApi = (id) => apiJson(`/api/tasks/${encodeURIComponent(id)}/cancel`, 'POST', {});
export const snoozeTaskApi = (id, minutes = 10) => apiJson(`/api/tasks/${encodeURIComponent(id)}/snooze`, 'POST', { minutes });
export const fetchTaskHistoryApi = (limit = 20) => apiJson(`/api/tasks/history?limit=${limit}`);

export const indexKnowledgeAsyncApi = (path, visionOcr = false) =>
  apiJson('/api/knowledge/index-async', 'POST', { path, visionOcr });
export const watchKnowledgeApi = (path) => apiJson('/api/knowledge/watch', 'POST', { path });
export const unwatchKnowledgeApi = (path) => apiJson('/api/knowledge/watch', 'DELETE', { path });
export const removeKnowledgeApi = (path) => apiJson('/api/knowledge/remove', 'POST', { path });

export const fetchJobsApi = () => apiJson('/api/jobs');
export const cancelJobApi = (id) => apiJson(`/api/jobs/${encodeURIComponent(id)}/cancel`, 'POST', {});

export const fetchSettingsApi = () => apiJson('/api/settings');
export const saveSettingsApi = (settings) => apiJson('/api/settings', 'PUT', settings);

export const fetchMcpServersApi = () => apiJson('/api/mcp/servers');
export const addMcpServerApi = (spec) => apiJson('/api/mcp/servers', 'POST', spec);
export const removeMcpServerApi = (id) => apiJson(`/api/mcp/servers/${encodeURIComponent(id)}`, 'DELETE');
export const connectMcpServerApi = (id) => apiJson(`/api/mcp/servers/${encodeURIComponent(id)}/connect`, 'POST', {});
export const disconnectMcpServerApi = (id) => apiJson(`/api/mcp/servers/${encodeURIComponent(id)}/disconnect`, 'POST', {});

export const fetchTrashApi = () => apiJson('/api/trash');
export const restoreTrashApi = (id) => apiJson(`/api/trash/${encodeURIComponent(id)}/restore`, 'POST', {});
export const emptyTrashApi = () => apiJson('/api/trash', 'DELETE');
