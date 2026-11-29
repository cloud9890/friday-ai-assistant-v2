/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — EDIT FILE
   Targeted search-and-replace or append on an existing Desktop/Documents file
   so the model does not have to rewrite entire files from scratch.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { resolveParent } from './helpers.js';

export default {
  name: 'edit_file',
  description: 'Edits an existing file in Desktop or Documents by replacing exact text (mode="replace") or appending text to the end (mode="append").',
  parameters: {
    type: 'object',
    properties: {
      fileName: { type: 'string', description: 'Bare file name inside Desktop or Documents' },
      parent: { type: 'string', enum: ['desktop', 'documents'] },
      mode: { type: 'string', enum: ['replace', 'append'] },
      find: { type: 'string', description: 'Exact text to replace (required when mode="replace")' },
      replace: { type: 'string', description: 'Replacement text (for mode="replace") or text to append (for mode="append")' },
      replaceAll: { type: 'boolean', description: 'Replace all occurrences instead of the first (default false)' }
    },
    required: ['fileName', 'parent', 'mode', 'replace']
  },
  risk: RISK.MEDIUM,
  permissions: [PERMISSION.READ_FILES, PERMISSION.WRITE_FILES],
  confirmation: CONFIRMATION.NONE,

  policyHints(args) {
    const dir = resolveParent(args.parent);
    if (!dir) return { __policyError: 'parent must be "desktop" or "documents"' };
    const name = String(args.fileName || '').trim();
    if (!name) return { __policyError: 'fileName is required' };
    return { __fileName: name, __targetPath: path.join(dir, name) };
  },

  describe(args) {
    return `Edit "${args.fileName}" (${args.mode || 'replace'}) in ${String(args.parent || 'desktop').toUpperCase()}.`;
  },

  execute(args, ctx, hints) {
    const target = hints.__targetPath;
    if (!target) return 'Error: edit target was not certified.';
    if (!fs.existsSync(target)) return `Error: "${target}" does not exist. Use write_file to create a new file.`;

    const mode = String(args.mode || 'replace').toLowerCase();
    const replacement = String(args.replace ?? '');

    if (mode === 'append') {
      fs.appendFileSync(target, replacement, 'utf8');
      return `Appended ${replacement.length} characters to ${target}.`;
    }

    const find = String(args.find ?? '');
    if (!find) return 'Error: "find" text is required when mode is "replace".';

    const original = fs.readFileSync(target, 'utf8');
    if (!original.includes(find)) {
      return `Error: could not find the requested text in ${path.basename(target)}.`;
    }

    const updated = args.replaceAll
      ? original.split(find).join(replacement)
      : original.replace(find, replacement);
    fs.writeFileSync(target, updated, 'utf8');
    return `Updated ${target}.`;
  }
};
