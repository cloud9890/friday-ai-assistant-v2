/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — MANAGE DIRECTIVES (unified HUD + voice task log)
   Reads and updates the server-backed Directives list shown in the HUD card.
   ========================================================================== */

import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import {
  listDirectives, addDirective, completeDirectiveByQuery, deleteDirective
} from '../lib/directives.js';

export default {
  name: 'manage_directives',
  description: 'Manages the user\'s HUD Directives / task list: list, add, complete, or delete directives ("add a directive to review Q4 slides", "mark the Q4 slides directive done", "what are my active directives?").',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'add', 'complete', 'delete'] },
      text: { type: 'string', description: 'Directive text (for add) or matching keyword/ID (for complete/delete)' },
      priority: { type: 'string', enum: ['low', 'normal', 'high'], description: 'Optional priority when adding' }
    },
    required: ['action']
  },
  risk: RISK.LOW,
  permissions: [PERMISSION.MEMORY_WRITE],
  confirmation: CONFIRMATION.NONE,
  schedulable: false,

  execute(args) {
    const action = String(args.action || 'list').toLowerCase();
    if (action === 'list') {
      const items = listDirectives({ includeCompleted: true });
      if (!items.length) return 'No directives logged right now, Boss.';
      const active = items.filter(d => !d.completed);
      const done = items.filter(d => d.completed);
      const lines = active.map((d, i) => `${i + 1}. [ACTIVE${d.priority === 'high' ? ' !HIGH' : ''}] ${d.text}`);
      if (done.length) lines.push(`(${done.length} completed directive${done.length === 1 ? '' : 's'})`);
      return lines.join('\n');
    }
    if (action === 'add') {
      const added = addDirective(args.text, { priority: args.priority || 'normal' });
      if (!added) return 'Error: directive text is required.';
      return `Directive logged: "${added.text}" (priority: ${added.priority}).`;
    }
    if (action === 'complete') {
      const item = completeDirectiveByQuery(args.text);
      if (!item) return `No active directive matching "${args.text || ''}".`;
      return `Marked directive completed: "${item.text}".`;
    }
    if (action === 'delete') {
      const removed = deleteDirective(args.text);
      if (!removed) return `No directive matching "${args.text || ''}".`;
      return `Removed directive: "${removed.text}".`;
    }
    return `Error: unsupported directive action "${action}".`;
  }
};
