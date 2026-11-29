/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — KNOWLEDGE FOLDER AUTO-WATCHER
   Debounced fs.watch auto-sync for indexed folders. Every target path is
   re-verified through checkIndexPath() before watching or re-indexing, and
   watchers clean up cleanly when stopped or on server shutdown.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import { checkIndexPath } from '../security/path-policy.js';
import { indexFolder } from './knowledge.js';

const DEBOUNCE_MS = 2000;
const watchers = new Map(); // resolvedRoot -> { watcher, timer, syncing, pending, startedAt, lastSyncAt }

export function watchFolder(root, { onSync = null } = {}) {
  const abs = path.resolve(String(root || ''));
  const guard = checkIndexPath(abs);
  if (!guard.ok) return { ok: false, error: guard.reason };

  let stat;
  try { stat = fs.statSync(abs); } catch { stat = null; }
  if (!stat || !stat.isDirectory()) return { ok: false, error: 'not a folder' };

  if (watchers.has(abs)) return { ok: true, root: abs, alreadyWatching: true };

  const state = {
    root: abs,
    watcher: null,
    timer: null,
    syncing: false,
    pending: false,
    startedAt: new Date().toISOString(),
    lastSyncAt: null
  };

  const triggerSync = async () => {
    state.timer = null;
    if (state.syncing) { state.pending = true; return; }
    state.syncing = true;
    try {
      const res = await indexFolder({ root: abs });
      state.lastSyncAt = new Date().toISOString();
      onSync?.(res);
    } catch { /* best-effort background sync */ }
    finally {
      state.syncing = false;
      if (state.pending) {
        state.pending = false;
        scheduleSync();
      }
    }
  };

  const scheduleSync = () => {
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(triggerSync, DEBOUNCE_MS);
    state.timer.unref?.();
  };

  try {
    // Recursive watch works on Windows & macOS and Linux Node 22; fall back gracefully if unsupported.
    try {
      state.watcher = fs.watch(abs, { recursive: true }, () => scheduleSync());
    } catch {
      state.watcher = fs.watch(abs, () => scheduleSync());
    }
    state.watcher.on('error', () => { unwatchFolder(abs); });
  } catch (e) {
    return { ok: false, error: `Could not watch folder: ${e.message}` };
  }

  watchers.set(abs, state);
  return { ok: true, root: abs };
}

export function unwatchFolder(root) {
  const abs = path.resolve(String(root || ''));
  const state = watchers.get(abs);
  if (!state) return false;
  if (state.timer) clearTimeout(state.timer);
  try { state.watcher?.close(); } catch {}
  watchers.delete(abs);
  return true;
}

export function watchedFolders() {
  return [...watchers.values()].map(w => ({
    root: w.root,
    startedAt: w.startedAt,
    lastSyncAt: w.lastSyncAt,
    syncing: w.syncing
  }));
}

export function stopAllWatchers() {
  for (const root of [...watchers.keys()]) unwatchFolder(root);
}
