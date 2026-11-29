/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — MOVE OR RENAME PATH
   Safely moves or renames a file or folder inside Desktop / Documents.
   Both source and destination are certified by the kernel via MOVE_FILES.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { checkFileName } from '../security/path-policy.js';
import { resolveParent } from './helpers.js';

function resolveMove(args) {
  const fromDir = resolveParent(args.fromParent || args.parent);
  const toDir = resolveParent(args.toParent || args.fromParent || args.parent);
  if (!fromDir || !toDir) return { error: 'fromParent and toParent must be "desktop" or "documents"' };
  const fromName = String(args.name || '').trim();
  const toName = String(args.newName || args.name || '').trim();
  if (!fromName || !checkFileName(fromName).ok) return { error: 'invalid source name' };
  if (!toName || !checkFileName(toName).ok) return { error: 'invalid destination name' };
  const from = path.join(fromDir, fromName);
  const to = path.join(toDir, toName);
  if (from.toLowerCase() === to.toLowerCase()) return { error: 'source and destination are identical' };
  return { from, to };
}

export default {
  name: 'move_path',
  description: 'Moves or renames a file or folder within/between Desktop and Documents (never overwrites an existing target).',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Current file or folder name (bare name)' },
      fromParent: { type: 'string', enum: ['desktop', 'documents'], description: 'Source folder' },
      newName: { type: 'string', description: 'New file or folder name (defaults to keeping current name)' },
      toParent: { type: 'string', enum: ['desktop', 'documents'], description: 'Destination folder (defaults to fromParent)' }
    },
    required: ['name', 'fromParent']
  },
  risk: RISK.MEDIUM,
  permissions: [PERMISSION.MOVE_FILES],
  confirmation: CONFIRMATION.NONE,

  policyHints(args) {
    const plan = resolveMove(args);
    if (plan.error) return { __policyError: plan.error };
    return { __moves: [{ from: plan.from, to: plan.to }] };
  },

  describe(args) {
    const plan = resolveMove(args);
    return plan.error ? `Move "${args.name}".` : `Move ${plan.from} -> ${plan.to}.`;
  },

  execute(args, ctx, hints) {
    const pair = Array.isArray(hints.__moves) ? hints.__moves[0] : null;
    if (!pair) return 'Error: move operation was not certified.';
    if (!fs.existsSync(pair.from)) return `Error: "${pair.from}" does not exist.`;
    if (fs.existsSync(pair.to)) return `Error: "${pair.to}" already exists (refusing to overwrite).`;

    fs.mkdirSync(path.dirname(pair.to), { recursive: true });
    try {
      fs.renameSync(pair.from, pair.to);
    } catch (err) {
      if (err.code !== 'EXDEV') throw err;
      fs.cpSync(pair.from, pair.to, { recursive: true });
      fs.rmSync(pair.from, { recursive: true, force: true });
    }
    return `Moved ${pair.from} to ${pair.to}.`;
  }
};
