/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — MANAGE ROUTINES (save/list/delete named macros)
   Saves reusable multi-step presets like "Morning Mode" or "Deep Work".
   Validates every step against app & network policies on save as well as
   at run time (see run_routine.js).
   ========================================================================== */

import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { resolveApp, SENSITIVE_EXECUTABLES } from '../security/app-policy.js';
import { checkUrl } from '../security/network-policy.js';
import { listRoutines, saveRoutine, deleteRoutine, sanitizeSteps } from '../lib/routines.js';

function validateRoutineSteps(steps) {
  const check = sanitizeSteps(steps);
  if (!check.ok) return check;
  for (const s of check.steps) {
    if (s.type === 'app') {
      const app = resolveApp(s.target);
      if (!app.ok) return { ok: false, error: `app step "${s.target}": ${app.reason}` };
      if (app.sensitive || SENSITIVE_EXECUTABLES.has(String(app.target || '').toLowerCase())) {
        return { ok: false, error: `routine cannot include sensitive shell app "${s.target}"` };
      }
    } else if (s.type === 'url') {
      const u = checkUrl(s.target, { allowPrivate: false });
      if (!u.ok) return { ok: false, error: `url step "${s.target}": ${u.reason}` };
    }
  }
  return check;
}

export default {
  name: 'manage_routines',
  description: 'Lists, saves, or deletes named multi-step routines (e.g. "Morning Mode", "Deep Work"). Use run_routine to execute a saved routine.',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'save', 'delete'] },
      name: { type: 'string', description: 'Routine name (for save or delete)' },
      description: { type: 'string', description: 'Optional short description when saving' },
      steps: {
        type: 'array',
        description: 'Steps for save: [{ type: "app"|"url"|"delay", target?: string, ms?: number }]',
        items: {
          type: 'object',
          properties: {
            type: { type: 'string', enum: ['app', 'url', 'delay'] },
            target: { type: 'string' },
            ms: { type: 'number' }
          }
        }
      }
    },
    required: ['action']
  },
  risk: RISK.LOW,
  permissions: [PERMISSION.MEMORY_WRITE],
  confirmation: CONFIRMATION.NONE,

  execute(args) {
    const action = String(args.action || 'list').toLowerCase();
    if (action === 'list') {
      const items = listRoutines();
      if (!items.length) return 'No saved routines yet, Boss.';
      return items
        .map(r => `- ${r.name} (${r.steps.length} steps)${r.description ? `: ${r.description}` : ''}`)
        .join('\n');
    }
    if (action === 'save') {
      const valid = validateRoutineSteps(args.steps);
      if (!valid.ok) return `Error: ${valid.error}`;
      const res = saveRoutine({ name: args.name, description: args.description, steps: valid.steps });
      if (!res.ok) return `Error: ${res.error}`;
      return `Saved routine "${res.routine.name}" with ${res.routine.steps.length} steps.`;
    }
    if (action === 'delete') {
      const removed = deleteRoutine(args.name);
      if (!removed) return `No saved routine named "${args.name || ''}".`;
      return `Deleted routine "${removed.name}".`;
    }
    return `Error: unsupported routine action "${action}".`;
  }
};
