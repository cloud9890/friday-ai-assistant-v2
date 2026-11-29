/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — SEARCH CODE
   Fast regex/literal code search inside an allowed directory returning exact
   `path:line` citations. Re-verifies every traversed entry with checkIndexPath
   so .git, node_modules, data/, .env*, and credential files are never read.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { checkIndexPath } from '../security/path-policy.js';
import { TEXT_EXTENSIONS } from '../lib/extract.js';
import { resolveIndexTarget } from '../lib/knowledge.js';

const MAX_FILES = 1500;
const MAX_DEPTH = 12;
const MAX_FILE_BYTES = 512 * 1024;
const MAX_MATCHES = 40;

export function searchCodeDir({ root, pattern, isRegex = false, caseSensitive = false, fileExt = '', maxMatches = MAX_MATCHES } = {}) {
  const abs = path.resolve(String(root || ''));
  const guard = checkIndexPath(abs);
  if (!guard.ok) return { ok: false, error: guard.reason, matches: [] };
  if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
    return { ok: false, error: 'folder does not exist', matches: [] };
  }

  let matcher;
  try {
    const flags = caseSensitive ? '' : 'i';
    const src = isRegex ? String(pattern) : String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    matcher = new RegExp(src, flags);
  } catch (e) {
    return { ok: false, error: `invalid regex: ${e.message}`, matches: [] };
  }

  const wantedExt = fileExt ? (fileExt.startsWith('.') ? fileExt.toLowerCase() : `.${fileExt.toLowerCase()}`) : '';
  const limit = Math.max(1, Math.min(100, Number(maxMatches) || MAX_MATCHES));
  const matches = [];
  let scannedFiles = 0;
  let capped = false;

  const visit = (dir, depth) => {
    if (capped || depth > MAX_DEPTH || matches.length >= limit) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }

    for (const entry of entries) {
      if (capped || matches.length >= limit) return;
      const full = path.join(dir, entry.name);
      if (!checkIndexPath(full).ok) continue;
      if (entry.isDirectory()) { visit(full, depth + 1); continue; }
      if (!entry.isFile()) continue;

      const ext = path.extname(entry.name).toLowerCase();
      if (wantedExt && ext !== wantedExt) continue;
      if (!TEXT_EXTENSIONS.has(ext)) continue;

      scannedFiles++;
      if (scannedFiles > MAX_FILES) { capped = true; return; }

      let stat;
      try { stat = fs.statSync(full); } catch { continue; }
      if (stat.size > MAX_FILE_BYTES) continue;

      let text;
      try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
      if (text.includes('\0')) continue;

      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length && matches.length < limit; i++) {
        if (matcher.test(lines[i])) {
          matches.push({
            path: path.relative(abs, full) || entry.name,
            line: i + 1,
            text: lines[i].trim().slice(0, 180)
          });
        }
      }
    }
  };

  visit(abs, 0);
  return { ok: true, root: abs, scannedFiles, capped, matches };
}

export default {
  name: 'search_code',
  description: 'Searches source code/text files inside a folder (Home/Desktop/Documents) for a literal string or regex, returning exact file:line citations.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Folder path or "desktop" / "documents"' },
      pattern: { type: 'string', description: 'Text or regex pattern to search for' },
      isRegex: { type: 'boolean', description: 'Treat pattern as a JavaScript regular expression (default false)' },
      caseSensitive: { type: 'boolean', description: 'Case-sensitive search (default false)' },
      fileExt: { type: 'string', description: 'Optional extension filter, e.g. ".js" or ".py"' }
    },
    required: ['path', 'pattern']
  },
  risk: RISK.LOW,
  permissions: [PERMISSION.INDEX_READ],
  confirmation: CONFIRMATION.NONE,
  schedulable: true,

  policyHints(args) {
    const dir = resolveIndexTarget(args.path);
    if (!dir) return { __policyError: 'path to a folder is required' };
    return { __readDirs: [dir] };
  },

  describe(args) {
    return `Search code in "${args.path}" for "${args.pattern}".`;
  },

  execute(args, ctx, hints) {
    const dir = Array.isArray(hints.__readDirs) ? hints.__readDirs[0] : null;
    if (!dir) return 'Error: search directory was not certified.';
    if (!args.pattern || !String(args.pattern).trim()) return 'Error: pattern is required.';

    const res = searchCodeDir({
      root: dir,
      pattern: args.pattern,
      isRegex: Boolean(args.isRegex),
      caseSensitive: Boolean(args.caseSensitive),
      fileExt: args.fileExt || ''
    });
    if (!res.ok) return `Error: ${res.error}`;
    if (!res.matches.length) return `No matches for "${args.pattern}" across ${res.scannedFiles} files in ${dir}.`;

    const formatted = res.matches.map(m => `${m.path}:${m.line}: ${m.text}`).join('\n');
    return `Found ${res.matches.length} match${res.matches.length === 1 ? '' : 'es'} (scanned ${res.scannedFiles} files${res.capped ? ', file cap reached' : ''}):\n${formatted}`;
  }
};
