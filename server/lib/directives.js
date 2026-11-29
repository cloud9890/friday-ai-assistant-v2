/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — DIRECTIVES (persistent task log)
   Server-backed directives store under data/directives.json so both the HUD
   and F.R.I.D.A.Y.'s voice/agent skills share the same live task list.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const MAX_DIRECTIVES = 200;
const MAX_TEXT = 240;

function directivesFile() {
  return path.join(process.cwd(), 'data', 'directives.json');
}

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(directivesFile(), 'utf8'));
    return { directives: Array.isArray(parsed.directives) ? parsed.directives : [] };
  } catch {
    return { directives: [] };
  }
}

function persist(store) {
  const file = directivesFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function cleanText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

function makeId() {
  return `dir_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

export function listDirectives({ includeCompleted = true } = {}) {
  const { directives } = load();
  return includeCompleted ? directives : directives.filter(d => !d.completed);
}

export function addDirective(textOrObj, opts = {}) {
  const isObj = textOrObj && typeof textOrObj === 'object';
  const rawText = isObj ? textOrObj.text : textOrObj;
  const priority = isObj ? (textOrObj.priority || opts.priority || 'normal') : (opts.priority || 'normal');
  const clean = cleanText(rawText);
  if (!clean) return null;
  const store = load();
  const validPriority = ['low', 'normal', 'high'].includes(String(priority).toLowerCase())
    ? String(priority).toLowerCase()
    : 'normal';
  const entry = {
    id: makeId(),
    text: clean,
    priority: validPriority,
    completed: false,
    createdAt: new Date().toISOString(),
    completedAt: null
  };
  store.directives.unshift(entry);
  if (store.directives.length > MAX_DIRECTIVES) {
    store.directives = store.directives.slice(0, MAX_DIRECTIVES);
  }
  persist(store);
  return entry;
}

export function toggleDirective(id, forcedState = null) {
  const store = load();
  const item = store.directives.find(d => String(d.id) === String(id));
  if (!item) return null;
  item.completed = (forcedState === null || forcedState === undefined) ? !item.completed : Boolean(forcedState);
  item.completedAt = item.completed ? new Date().toISOString() : null;
  persist(store);
  return item;
}

export function completeDirectiveByQuery(query) {
  const q = cleanText(query).toLowerCase();
  if (!q) return null;
  const store = load();
  const item = store.directives.find(d => !d.completed && (String(d.id) === q || d.text.toLowerCase().includes(q)));
  if (!item) return null;
  item.completed = true;
  item.completedAt = new Date().toISOString();
  persist(store);
  return item;
}

export function deleteDirective(idOrQuery) {
  const q = cleanText(idOrQuery).toLowerCase();
  if (!q) return null;
  const store = load();
  const idx = store.directives.findIndex(d => String(d.id).toLowerCase() === q || d.text.toLowerCase().includes(q));
  if (idx === -1) return null;
  const [removed] = store.directives.splice(idx, 1);
  persist(store);
  return removed;
}

/** One-time helper so legacy browser localStorage directives merge cleanly without dupes. */
export function importDirectives(items = []) {
  if (!Array.isArray(items) || !items.length) return listDirectives();
  const store = load();
  const existing = new Set(store.directives.map(d => d.text.toLowerCase()));
  let changed = false;
  for (const raw of items) {
    const clean = cleanText(raw?.text);
    if (!clean || existing.has(clean.toLowerCase())) continue;
    existing.add(clean.toLowerCase());
    store.directives.push({
      id: makeId(),
      text: clean,
      priority: 'normal',
      completed: Boolean(raw?.completed),
      createdAt: new Date().toISOString(),
      completedAt: raw?.completed ? new Date().toISOString() : null
    });
    changed = true;
  }
  if (changed) {
    store.directives = store.directives.slice(0, MAX_DIRECTIVES);
    persist(store);
  }
  return store.directives;
}

export function directivesFilePath() {
  return directivesFile();
}
