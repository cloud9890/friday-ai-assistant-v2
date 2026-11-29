/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — SCHEDULER (proactive jobs)
   Persisted reminders/tasks in data/jobs.json plus a single tick loop. The
   file IS the state (no in-process cache), so pending work survives a server
   restart; overdue jobs are caught up the moment the loop starts.

   Authority stays in the kernel: this module only stores and fires. Whether a
   job may be created is decided by the SCHEDULE_WRITE policy before the skill
   ever reaches the executor.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { nextOccurrence } from './schedule-time.js';

const JOBS_FILE = path.join(process.cwd(), 'data', 'jobs.json');
const MAX_JOBS = 200;
const MAX_HISTORY = 100;
const MAX_TEXT_CHARS = 300;
const DONE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // keep finished jobs two weeks
const DEFAULT_TICK_MS = 15000;

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
    return {
      jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
      history: Array.isArray(parsed.history) ? parsed.history : []
    };
  } catch {
    return { jobs: [], history: [] };
  }
}

function persist(store) {
  try {
    fs.mkdirSync(path.dirname(JOBS_FILE), { recursive: true });
    const tmp = `${JOBS_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
    fs.renameSync(tmp, JOBS_FILE);
    return true;
  } catch (e) {
    console.warn('Scheduler persist failed:', e.message);
    return false;
  }
}

function clean(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT_CHARS);
}

function makeId() {
  return `job_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

/** Drops long-finished jobs, then trims the oldest finished entries to the cap without dropping pending jobs. */
export function prune(jobs, now = Date.now()) {
  const kept = jobs.filter(j => j.status === 'pending'
    || now - Date.parse(j.firedAt || j.at || j.createdAt) < DONE_TTL_MS);
  if (kept.length <= MAX_JOBS) return kept;
  const pending = kept.filter(j => j.status === 'pending');
  const done = kept.filter(j => j.status !== 'pending');
  const doneBudget = Math.max(0, MAX_JOBS - pending.length);
  return doneBudget > 0 ? [...pending, ...done.slice(-doneBudget)] : pending;
}

/**
 * Creates a pending job. `at` is an ISO 8601 timestamp.
 * Optional `recurrence` ('daily' | 'weekdays' | 'hourly' | 'every_N_hours' | 'every_N_minutes')
 * causes the job to automatically reschedule itself after firing.
 *
 * @param {{text: string, at: string, kind?: string, recurrence?: string|null, action?: {skill: string, args: object}|null}} spec
 */
export function scheduleJob({ text, at, kind = 'reminder', recurrence = null, action = null } = {}) {
  const store = load();
  const job = {
    id: makeId(),
    kind: String(kind || 'reminder'),
    text: clean(text),
    at: new Date(at).toISOString(),
    createdAt: new Date().toISOString(),
    status: 'pending',
    firedAt: null,
    recurrence: recurrence || null,
    runCount: 0
  };
  if (action && typeof action.skill === 'string' && action.skill.trim()) {
    job.action = {
      skill: action.skill.trim(),
      args: (action.args && typeof action.args === 'object' && !Array.isArray(action.args)) ? action.args : {}
    };
  }
  store.jobs = prune([...store.jobs, job]);
  persist(store);
  return job;
}

/** Snoozes a pending or recently-fired job by `minutes` (clamped 1..1440). */
export function snoozeJob(id, minutes = 10, now = Date.now()) {
  const mins = Math.max(1, Math.min(1440, Math.round(Number(minutes) || 10)));
  const store = load();
  const job = store.jobs.find(j => j.id === String(id || ''));
  if (!job || job.status === 'cancelled') return null;
  job.status = 'pending';
  job.at = new Date(now + mins * 60_000).toISOString();
  job.snoozedAt = new Date(now).toISOString();
  persist(store);
  return job;
}

/** Appends a run-history entry (newest first) for visibility in the HUD. */
export function recordJobHistory(entry = {}) {
  const store = load();
  const record = {
    id: `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    jobId: entry.jobId || null,
    kind: entry.kind || 'reminder',
    text: clean(entry.text || ''),
    skill: entry.skill || null,
    status: entry.status || 'done',
    summary: clean(entry.summary || '', 400),
    ranAt: entry.ranAt || new Date().toISOString()
  };
  store.history = [record, ...(store.history || [])].slice(0, MAX_HISTORY);
  persist(store);
  return record;
}

export function listJobHistory(limit = 30) {
  const max = Math.max(1, Math.min(MAX_HISTORY, Number(limit) || 30));
  return (load().history || []).slice(0, max);
}

/** Pending jobs, soonest first. */
export function pendingJobs() {
  return load().jobs
    .filter(j => j.status === 'pending')
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** Every job, newest activity first (includes fired/cancelled for the HUD). */
export function listJobs() {
  return load().jobs.slice().sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

export function getJob(id) {
  const wanted = String(id || '');
  return load().jobs.find(j => j.id === wanted) || null;
}

/** Cancels one pending job. Returns the job, or null if it was not pending. */
export function cancelJob(id) {
  const store = load();
  const job = store.jobs.find(j => j.id === String(id || '') && j.status === 'pending');
  if (!job) return null;
  job.status = 'cancelled';
  job.cancelledAt = new Date().toISOString();
  persist(store);
  return job;
}

/** Cancels every pending job whose text matches (case-insensitive substring). */
export function cancelJobsByText(text) {
  const needle = clean(text).toLowerCase();
  if (!needle) return [];
  const store = load();
  const hits = store.jobs.filter(j => j.status === 'pending' && j.text.toLowerCase().includes(needle));
  for (const job of hits) {
    job.status = 'cancelled';
    job.cancelledAt = new Date().toISOString();
  }
  if (hits.length) persist(store);
  return hits;
}

/**
 * Marks every pending job whose time has arrived as fired.
 * Pure and injectable-now so it is deterministic under test.
 * @returns {Array<object>} the jobs that fired, soonest first
 */
export function tick(now = Date.now()) {
  const store = load();
  const due = [];
  const firedIso = new Date(now).toISOString();
  for (const job of store.jobs) {
    if (job.status !== 'pending') continue;
    if (Date.parse(job.at) <= now) {
      const firedSnapshot = { ...job, status: 'fired', firedAt: firedIso };
      job.firedAt = firedIso;
      job.runCount = (Number(job.runCount) || 0) + 1;
      if (job.recurrence) {
        const next = nextOccurrence(job.at, job.recurrence, now);
        if (next) {
          job.at = next.toISOString();
          job.status = 'pending';
        } else {
          job.status = 'fired';
        }
      } else {
        job.status = 'fired';
      }
      if (!job.action) {
        store.history = [{
          id: `run_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
          jobId: job.id,
          kind: job.kind,
          text: job.text,
          skill: null,
          status: 'fired',
          summary: job.text,
          ranAt: firedIso
        }, ...(store.history || [])].slice(0, MAX_HISTORY);
      }
      due.push(firedSnapshot);
    }
  }
  if (due.length) {
    store.jobs = prune(store.jobs, now);
    persist(store);
  }
  return due.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

let timer = null;

/**
 * Starts the tick loop. Runs one tick immediately (catch-up for jobs that came
 * due while the server was down) then every `intervalMs`. The timer is
 * unref'd so it never keeps the process alive on its own.
 *
 * @param {{onFire?: (job: object) => any, intervalMs?: number}} options
 * @returns {() => void} stop function
 */
export function startScheduler({ onFire = null, intervalMs = DEFAULT_TICK_MS } = {}) {
  stopScheduler();

  const run = () => {
    let fired = [];
    try {
      fired = tick();
    } catch (e) {
      console.warn('Scheduler tick failed:', e.message);
      return;
    }
    for (const job of fired) {
      try {
        const result = onFire ? onFire(job) : null;
        if (result && typeof result.catch === 'function') {
          result.catch(e => console.warn('Scheduler handler failed:', e.message));
        }
      } catch (e) {
        console.warn('Scheduler handler failed:', e.message);
      }
    }
  };

  run();
  timer = setInterval(run, intervalMs);
  timer.unref?.();
  return stopScheduler;
}

export function stopScheduler() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}

export function jobsFilePath() {
  return JOBS_FILE;
}
