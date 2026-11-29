/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — RUN ROUTINE (execute saved named macro preset)
   Loads the saved routine's steps in policyHints() so the kernel certifies
   every single step through SCRIPT_EXECUTE before confirmation & execution.
   ========================================================================== */

import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { getRoutine } from '../lib/routines.js';
import executeMacro from './execute_macro.js';

export default {
  name: 'run_routine',
  description: 'Runs a previously saved named routine (e.g. "Morning Mode", "Deep Work"). Requires confirmation and validates every step through the policy kernel.',
  parameters: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Saved routine name or ID' }
    },
    required: ['name']
  },
  risk: RISK.HIGH,
  permissions: [PERMISSION.SCRIPT_EXECUTE, PERMISSION.LAUNCH_PROCESS],
  confirmation: CONFIRMATION.ALWAYS,

  policyHints(args) {
    const routine = getRoutine(args.name);
    if (!routine) return { __policyError: `Unknown routine "${args.name || ''}". Use manage_routines(list) to see saved routines.` };
    return { __steps: routine.steps };
  },

  describe(args) {
    const routine = getRoutine(args.name);
    if (!routine) return `Run routine "${args.name}".`;
    const summary = routine.steps.map(s => s.type === 'delay' ? `wait ${s.ms}ms` : s.target).join(' -> ');
    return `Run routine "${routine.name}": ${summary}.`;
  },

  async execute(args, ctx, hints) {
    const steps = Array.isArray(hints.__steps) ? hints.__steps : null;
    if (!steps || !steps.length) return 'Error: routine steps were not certified.';
    return executeMacro.execute({ steps }, ctx, hints);
  }
};
