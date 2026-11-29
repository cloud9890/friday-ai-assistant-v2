/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — NAMED ROUTINES (saved macro presets)
   Persists reusable multi-step routines (e.g. "Morning Mode", "Deep Work")
   in data/routines.json. Execution still goes through the policy kernel so
   no saved routine can bypass app or network restrictions.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const MAX_ROUTINES = 50;
const MAX_STEPS = 20;

function routinesFile() {
  return path.join(process.cwd(), 'data', 'routines.json');
}

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(routinesFile(), 'utf8'));
    return { routines: Array.isArray(parsed.routines) ? parsed.routines : [] };
  } catch {
    return { routines: [] };
  }
}

function persist(store) {
  const file = routinesFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function slug(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48)
    || `routine-${crypto.randomBytes(3).toString('hex')}`;
}

export function sanitizeSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > MAX_STEPS) {
    return { ok: false, error: `steps must be an array of 1-${MAX_STEPS} items` };
  }
  const clean = [];
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i];
    if (!s || typeof s !== 'object') return { ok: false, error: `step ${i + 1} is invalid` };
    if (s.type === 'app' || s.type === 'open_app' || s.type === 'url' || s.type === 'open_url') {
      const target = String(s.target || '').trim();
      if (!target) return { ok: false, error: `step ${i + 1} requires a target` };
      const normalizedType = (s.type === 'app' || s.type === 'open_app') ? 'app' : 'url';
      clean.push({ type: normalizedType, target });
    } else if (s.type === 'delay') {
      const ms = Math.min(Math.max(0, Number(s.ms) || 1000), 10000);
      clean.push({ type: 'delay', ms });
    } else {
      return { ok: false, error: `step ${i + 1} has unsupported type "${s.type}"` };
    }
  }
  return { ok: true, steps: clean };
}

export function listRoutines() {
  return load().routines;
}

export function getRoutine(idOrName) {
  const needle = String(idOrName || '').trim().toLowerCase();
  if (!needle) return null;
  const { routines } = load();
  return routines.find(r => r.id.toLowerCase() === needle || r.name.toLowerCase() === needle)
    || routines.find(r => r.name.toLowerCase().includes(needle))
    || null;
}

export function saveRoutine({ name, description = '', steps }) {
  const cleanName = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (!cleanName) return { ok: false, error: 'Routine name is required' };
  const check = sanitizeSteps(steps);
  if (!check.ok) return check;

  const store = load();
  const id = slug(cleanName);
  const now = new Date().toISOString();
  const idx = store.routines.findIndex(r => r.id === id || r.name.toLowerCase() === cleanName.toLowerCase());
  const entry = {
    id,
    name: cleanName,
    description: String(description || '').trim().slice(0, 200),
    steps: check.steps,
    updatedAt: now,
    createdAt: idx === -1 ? now : store.routines[idx].createdAt
  };

  if (idx === -1) {
    store.routines.unshift(entry);
    if (store.routines.length > MAX_ROUTINES) store.routines = store.routines.slice(0, MAX_ROUTINES);
  } else {
    store.routines[idx] = entry;
  }
  persist(store);
  return { ok: true, routine: entry };
}

export function deleteRoutine(idOrName) {
  const needle = String(idOrName || '').trim().toLowerCase();
  if (!needle) return null;
  const store = load();
  const idx = store.routines.findIndex(r => r.id.toLowerCase() === needle || r.name.toLowerCase() === needle);
  if (idx === -1) return null;
  const [removed] = store.routines.splice(idx, 1);
  persist(store);
  return removed;
}

export function routinesFilePath() {
  return routinesFile();
}
