/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — DELETE PATH (confirmation required)
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { moveToTrash } from '../lib/trash.js';
import { resolveParent } from './helpers.js';

export default {
  name: 'delete_path',
  description: 'Deletes a Desktop/Documents file or folder by moving it to recoverable soft-trash (can be undone via restore_deleted_file); confirmation is handled automatically. list_dir first.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      parent: { type: 'string', enum: ['desktop', 'documents'] },
      permanent: { type: 'boolean', description: 'Set true only if Boss explicitly asks to bypass soft-trash and delete permanently' }
    },
    required: ['name', 'parent']
  },
  risk: RISK.HIGH,
  permissions: [PERMISSION.DELETE_FILES],
  confirmation: CONFIRMATION.ALWAYS,

  policyHints(args) {
    const dir = resolveParent(args.parent);
    if (!dir) return { __policyError: 'parent must be "desktop" or "documents"' };
    return { __fileName: args.name, __targetPath: path.join(dir, String(args.name || '')) };
  },

  describe(args) {
    const parent = String(args.parent || 'desktop').toUpperCase();
    if (args.permanent) return `Permanently delete "${args.name}" from ${parent} (cannot be undone).`;
    return `Move "${args.name}" from ${parent} to recoverable soft-trash.`;
  },

  execute(args, ctx, hints) {
    if (!hints.__targetPath) return 'Error: delete target was not certified.';
    if (!fs.existsSync(hints.__targetPath)) return `Error: "${hints.__targetPath}" does not exist.`;
    if (args.permanent) {
      fs.rmSync(hints.__targetPath, { recursive: true, force: false });
      return `Permanently deleted ${hints.__targetPath}.`;
    }
    const entry = moveToTrash(hints.__targetPath);
    return `Moved ${hints.__targetPath} to soft-trash (id: ${entry.id}). Say "undo delete" or use restore_deleted_file to recover it.`;
  }
};
