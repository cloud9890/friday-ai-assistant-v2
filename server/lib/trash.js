/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — SOFT TRASH & UNDO
   Moves deleted files/folders into data/trash/ with a manifest so accidental
   deletions can be restored to their original policy-certified path.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { checkWritePath } from '../security/path-policy.js';

const MAX_TRASH_ITEMS = 100;

function trashDir() {
  return path.join(process.cwd(), 'data', 'trash');
}

function manifestFile() {
  return path.join(trashDir(), 'manifest.json');
}

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestFile(), 'utf8'));
    return { items: Array.isArray(parsed.items) ? parsed.items : [] };
  } catch {
    return { items: [] };
  }
}

function persist(store) {
  const file = manifestFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function moveCrossDevice(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.cpSync(src, dest, { recursive: true, force: true });
    fs.rmSync(src, { recursive: true, force: true });
  }
}

/**
 * Moves an existing file or folder into FRIDAY's recoverable trash store.
 * Caller must already have certified `absPath` via checkDeletePath / kernel.
 */
export function moveToTrash(absPath) {
  const stat = fs.lstatSync(absPath);
  const id = `tr_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const baseName = path.basename(absPath);
  const storedName = `${id}_${baseName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
  const dest = path.join(trashDir(), storedName);

  fs.mkdirSync(trashDir(), { recursive: true });
  moveCrossDevice(absPath, dest);

  const store = load();
  const entry = {
    id,
    name: baseName,
    originalPath: path.resolve(absPath),
    storedName,
    isDirectory: stat.isDirectory(),
    size: stat.isDirectory() ? null : stat.size,
    trashedAt: new Date().toISOString()
  };
  store.items.unshift(entry);

  // Evict oldest items beyond cap (cleaning up their stored copies too)
  while (store.items.length > MAX_TRASH_ITEMS) {
    const evicted = store.items.pop();
    try { fs.rmSync(path.join(trashDir(), evicted.storedName), { recursive: true, force: true }); } catch {}
  }

  persist(store);
  return entry;
}

export function listTrash() {
  return load().items;
}

/**
 * Restores a soft-deleted item to its original path (re-checking write policy).
 * Never overwrites an existing file at the destination unless `overwrite` is true.
 */
export function restoreTrashItem(idOrName, { overwrite = false } = {}) {
  const needle = String(idOrName || '').trim().toLowerCase();
  const store = load();
  const idx = needle
    ? store.items.findIndex(i => i.id.toLowerCase() === needle || i.name.toLowerCase() === needle)
    : 0; // empty query restores the most recently deleted item
  if (idx === -1 || !store.items[idx]) {
    return { ok: false, error: needle ? `No trashed item matching "${idOrName}".` : 'Trash is empty.' };
  }

  const item = store.items[idx];
  const storedPath = path.join(trashDir(), item.storedName);
  if (!fs.existsSync(storedPath)) {
    store.items.splice(idx, 1);
    persist(store);
    return { ok: false, error: `Stored copy for "${item.name}" is missing.` };
  }

  const resolvedDest = path.resolve(item.originalPath);
  const policy = checkWritePath(resolvedDest);
  if (!policy.ok) {
    return { ok: false, error: `Restore destination blocked by path policy: ${policy.reason}` };
  }

  if (fs.existsSync(resolvedDest) && !overwrite) {
    return { ok: false, error: `A file or folder already exists at "${resolvedDest}".` };
  }

  fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });
  moveCrossDevice(storedPath, resolvedDest);
  store.items.splice(idx, 1);
  persist(store);
  return { ok: true, restored: item, path: resolvedDest, restoredPath: resolvedDest };
}

export function emptyTrash() {
  const store = load();
  const count = store.items.length;
  for (const item of store.items) {
    try { fs.rmSync(path.join(trashDir(), item.storedName), { recursive: true, force: true }); } catch {}
  }
  store.items = [];
  persist(store);
  return count;
}
