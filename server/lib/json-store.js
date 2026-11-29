/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — ATOMIC JSON / FILE STORE HELPERS
   Shared persistence primitives for all file-backed stores under data/.
   Writes via a PID+random sibling temp file and atomic rename, with
   Windows-safe EPERM/EBUSY retry and automatic temp cleanup on failure.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

/**
 * Reads and parses a JSON file, returning `fallback` (or calling it if a
 * function) when the file does not exist or contains invalid JSON.
 */
export function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return typeof fallback === 'function' ? fallback() : fallback;
  }
}

/**
 * Atomically writes UTF-8 text to `file` via a sibling temp file + rename.
 * Retries transient Windows EPERM/EBUSY lock errors briefly before failing.
 */
export function writeTextAtomic(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, contents, 'utf8');
    let lastErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (err) {
        lastErr = err;
        if (err.code !== 'EPERM' && err.code !== 'EBUSY') throw err;
        // Brief synchronous backoff for transient Windows AV/handle contention
        const until = Date.now() + 10 * (attempt + 1);
        while (Date.now() < until) { /* spin */ }
      }
    }
    throw lastErr;
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

/** Atomically writes pretty-printed JSON to `file`. */
export function writeJsonAtomic(file, data, { indent = 2 } = {}) {
  writeTextAtomic(file, JSON.stringify(data, null, indent));
}
