/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — RESTORE DELETED FILE (soft-trash undo)
   Restores an item deleted via delete_path back to its original Desktop or
   Documents path after the kernel re-certifies the destination write path.
   ========================================================================== */

import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { listTrash, restoreTrashItem } from '../lib/trash.js';

function findTarget(query) {
  const items = listTrash();
  if (!items.length) return null;
  const q = String(query || '').trim().toLowerCase();
  if (!q) return items[0];
  return items.find(i => i.id.toLowerCase() === q || i.name.toLowerCase() === q)
    || items.find(i => i.name.toLowerCase().includes(q))
    || null;
}

export default {
  name: 'restore_deleted_file',
  description: 'Restores a recently deleted file or folder from FRIDAY soft-trash back to its original Desktop/Documents path. Omit target to restore the most recently deleted item.',
  parameters: {
    type: 'object',
    properties: {
      target: { type: 'string', description: 'Optional trash ID or filename to restore (defaults to most recently deleted item)' }
    }
  },
  risk: RISK.MEDIUM,
  permissions: [PERMISSION.WRITE_FILES],
  confirmation: CONFIRMATION.NONE,

  policyHints(args) {
    const item = findTarget(args.target);
    if (!item) {
      return { __policyError: args.target ? `No trashed item matching "${args.target}"` : 'Trash is empty — nothing to restore' };
    }
    return { __fileName: item.name, __targetPath: item.originalPath };
  },

  describe(args) {
    const item = findTarget(args.target);
    return item ? `Restore "${item.name}" to ${item.originalPath}.` : 'Restore a deleted item from trash.';
  },

  execute(args) {
    const item = findTarget(args.target);
    if (!item) return 'Trash is empty — nothing to restore.';
    const res = restoreTrashItem(item.id);
    if (!res.ok) return `Error: ${res.error}`;
    return `Restored "${res.restored.name}" to ${res.path}.`;
  }
};
