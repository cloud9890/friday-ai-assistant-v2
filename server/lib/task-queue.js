/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — BACKGROUND TASK QUEUE
   Runs long-running local operations (large folder indexing, batch tasks)
   asynchronously with live progress reporting and cancellation so the HUD
   never blocks.
   ========================================================================== */

import crypto from 'crypto';

const MAX_HISTORY = 30;
const tasks = new Map();

function makeId() {
  return `bg_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function publicView(t) {
  return {
    id: t.id,
    type: t.type,
    label: t.label,
    status: t.status,
    progress: t.progress,
    message: t.message,
    result: t.result,
    error: t.error,
    createdAt: t.createdAt,
    startedAt: t.startedAt,
    finishedAt: t.finishedAt
  };
}

function trimHistory() {
  if (tasks.size <= MAX_HISTORY) return;
  const finished = [...tasks.values()]
    .filter(t => t.status !== 'queued' && t.status !== 'running')
    .sort((a, b) => String(a.finishedAt || '').localeCompare(String(b.finishedAt || '')));
  while (tasks.size > MAX_HISTORY && finished.length) {
    const oldest = finished.shift();
    tasks.delete(oldest.id);
  }
}

/**
 * Enqueues an async task. `run({ update, signal })` receives a progress
 * callback `update(progressPct, message)` and an `AbortSignal`.
 */
export function enqueueTask({ type = null, kind = null, label = 'Background task', run }) {
  if (typeof run !== 'function') throw new Error('enqueueTask requires a run() function');
  const controller = new AbortController();
  const entry = {
    id: makeId(),
    type: String(type || kind || 'task'),
    label: String(label).slice(0, 140),
    status: 'queued',
    progress: 0,
    message: 'Queued…',
    result: null,
    error: null,
    createdAt: new Date().toISOString(),
    startedAt: null,
    finishedAt: null,
    controller
  };
  tasks.set(entry.id, entry);
  trimHistory();

  const update = (progress, message) => {
    if (entry.status !== 'running') return;
    if (typeof progress === 'number' && Number.isFinite(progress)) {
      entry.progress = Math.max(0, Math.min(100, Math.round(progress)));
    }
    if (typeof message === 'string') {
      entry.message = message.slice(0, 200);
    }
  };
  const setProgress = (done, total, message) => {
    const pct = total > 0 ? Math.round((done / total) * 100) : 0;
    update(pct, message);
  };

  Promise.resolve().then(async () => {
    if (controller.signal.aborted) {
      entry.status = 'cancelled';
      entry.finishedAt = new Date().toISOString();
      return;
    }
    entry.status = 'running';
    entry.startedAt = new Date().toISOString();
    entry.message = 'Running…';
    try {
      const result = await run({ update, setProgress, signal: controller.signal });
      if (controller.signal.aborted) {
        entry.status = 'cancelled';
        entry.message = 'Cancelled';
      } else {
        entry.status = 'completed';
        entry.progress = 100;
        entry.result = result ?? null;
        if (typeof result === 'string') entry.message = result.slice(0, 200);
        else if (entry.message === 'Running…') entry.message = 'Done';
      }
    } catch (e) {
      if (controller.signal.aborted) {
        entry.status = 'cancelled';
        entry.message = 'Cancelled';
      } else {
        entry.status = 'failed';
        entry.error = e?.message || String(e);
        entry.message = entry.error.slice(0, 200);
      }
    } finally {
      entry.finishedAt = new Date().toISOString();
      trimHistory();
    }
  });

  return publicView(entry);
}

export function getTask(id) {
  const t = tasks.get(id);
  return t ? publicView(t) : null;
}

export function listTasks() {
  return [...tasks.values()]
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map(publicView);
}

export function cancelTask(id) {
  const t = tasks.get(id);
  if (!t) return null;
  if (t.status === 'queued' || t.status === 'running') {
    t.controller.abort();
    t.status = 'cancelled';
    t.message = 'Cancelled';
    t.finishedAt = new Date().toISOString();
  }
  return publicView(t);
}

export function clearCompletedTasks() {
  for (const [id, t] of tasks.entries()) {
    if (t.status !== 'queued' && t.status !== 'running') tasks.delete(id);
  }
}
