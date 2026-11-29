/* ==========================================================================
   F.R.I.D.A.Y. // SECURITY — AUDIT TRAIL
   Phase 1 (S9). Every policy decision and every executed action is recorded as
   one JSON line. Secrets are redacted, and event targets are stored only as
   hashes, so nothing sensitive ever reaches the file (M10).
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const AUDIT_DIR = path.resolve('data');
const AUDIT_FILE = path.join(AUDIT_DIR, 'audit.jsonl');

// Values under these keys are replaced before writing.
const SECRET_KEY = /(key|token|secret|password|passwd|authorization|auth|cookie|session|credential|apikey)/i;

// Free-text patterns that look like credentials.
const SECRET_VALUE_PATTERNS = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bgsk_[A-Za-z0-9_-]{12,}\b/g,
  /\bghp_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi,
  /\bxi-api-key\b/gi
];

const MAX_STRING = 500;
const MAX_DEPTH = 5;

function redactString(value) {
  let out = value;
  for (const re of SECRET_VALUE_PATTERNS) out = out.replace(re, '[REDACTED]');
  if (out.length > MAX_STRING) out = out.slice(0, MAX_STRING) + '…[truncated]';
  return out;
}

/**
 * Recursively redacts an arbitrary value. Never throws.
 * @param {*} value
 * @param {number} depth
 */
export function redact(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > MAX_DEPTH) return '[depth-limit]';

  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'function') return '[function]';

  if (Array.isArray(value)) {
    return value.slice(0, 50).map(v => redact(v, depth + 1));
  }

  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SECRET_KEY.test(k) ? '[REDACTED]' : redact(v, depth + 1);
    }
    return out;
  }
  return String(value);
}

/**
 * Stable, non-reversible reference for an audit target.
 *
 * M10: the trail used to persist raw user queries, file paths and app targets
 * in cleartext on disk. Events only need to be *correlatable*, so the cleartext
 * is replaced by a truncated SHA-256. `null` stays `null` so empty targets are
 * still distinguishable from hashed ones.
 *
 * @param {*} value
 * @returns {string|null}
 */
export function hashTarget(value) {
  if (value === undefined || value === null) return null;
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  if (!text) return null;
  const digest = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
  return `sha256:${digest}`;
}

function currentAuditFile() {
  return process.env.FRIDAY_AUDIT_LOG ? path.resolve(process.env.FRIDAY_AUDIT_LOG) : AUDIT_FILE;
}

function ensureDir(file) {
  try {
    const dir = path.dirname(file);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Appends one audit event. Auditing must never break a user action, so all
 * failures are swallowed after a single console warning.
 *
 * @param {{
 *   actor?: string, tool?: string, action?: string, risk?: string,
 *   decision?: string, reason?: string, target?: *, outcome?: string,
 *   durationMs?: number, taskId?: string
 * }} event
 */
export function auditEvent(event = {}) {
  try {
    const file = currentAuditFile();
    if (!ensureDir(file)) {
      console.log('⚠ F.R.I.D.A.Y. audit: cannot create data/ directory');
      return;
    }
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      actor: event.actor || 'api',
      tool: event.tool || 'unknown',
      action: event.action || null,
      risk: event.risk || null,
      decision: event.decision || null,
      reason: event.reason ? redactString(String(event.reason)) : null,
      target: hashTarget(event.target),
      outcome: event.outcome || null,
      durationMs: typeof event.durationMs === 'number' ? event.durationMs : null,
      taskId: event.taskId || null
    });
    fs.appendFileSync(file, line + '\n', 'utf8');
  } catch (e) {
    console.log('⚠ F.R.I.D.A.Y. audit write skipped:', e.message);
  }
}

export function auditFilePath() {
  return currentAuditFile();
}

/**
 * Redacts credentials inside an arbitrary text snippet without truncating it
 * to MAX_STRING (used by clipboard_read and similar text scrubbers).
 * Returns `{ text, redactedCount }`.
 */
export function scrubSecrets(text) {
  let out = String(text ?? '');
  let redactedCount = 0;
  for (const re of SECRET_VALUE_PATTERNS) {
    re.lastIndex = 0;
    out = out.replace(re, () => { redactedCount++; return '[REDACTED]'; });
  }
  return { text: out, redactedCount };
}

/**
 * Reads the newest entries from the audit trail (newest first) with optional
 * filtering by decision or tool name. Never throws.
 */
export function readAuditLog({ limit = 60, decision = null, tool = null } = {}) {
  try {
    const file = currentAuditFile();
    if (!fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, 'utf8');
    const lines = raw.split('\n');
    const out = [];
    const max = Math.max(1, Math.min(500, Number(limit) || 60));
    const decFilter = decision ? String(decision).toLowerCase() : null;
    const toolFilter = tool ? String(tool).toLowerCase() : null;

    for (let i = lines.length - 1; i >= 0 && out.length < max; i--) {
      const line = lines[i].trim();
      if (!line) continue;
      try {
        const entry = JSON.parse(line);
        if (decFilter && String(entry.decision || '').toLowerCase() !== decFilter) continue;
        if (toolFilter && !String(entry.tool || '').toLowerCase().includes(toolFilter)) continue;
        out.push(entry);
      } catch { /* ignore torn line */ }
    }
    return out;
  } catch {
    return [];
  }
}