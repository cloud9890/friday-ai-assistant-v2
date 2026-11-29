/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — SET REMINDER
   Turns Friday from reactive to proactive: a persisted job that fires a
   notification (native toast + HUD + spoken line) at a future time.

   The kernel certifies the time (SCHEDULE_WRITE policy) before this runs, so
   a missing, malformed or past timestamp never reaches the executor.
   ========================================================================== */

import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { scheduleJob } from '../lib/scheduler.js';
import { resolveAt, humanTime, normalizeRecurrence, humanRecurrence } from '../lib/schedule-time.js';

export default {
  name: 'set_reminder',
  description: 'Sets a real reminder (one-shot or recurring) that alerts the user at a future time ("remind me in 10 minutes to stretch", "remind me daily at 09:00 to standup"). Use delay_minutes for relative time, or when (ISO 8601) for clock time — get current time first with get_current_time. Optional recurrence: "daily", "weekdays", "hourly", "every 2 hours", "every 30 minutes".',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string' },
      when: { type: 'string' },
      delay_minutes: { type: 'number' },
      recurrence: { type: 'string', description: 'Optional: daily | weekdays | hourly | every <N> hours | every <N> minutes' }
    },
    required: ['text']
  },
  risk: RISK.LOW,
  permissions: [PERMISSION.SCHEDULE_WRITE],
  confirmation: CONFIRMATION.NONE,

  execute(args) {
    const at = resolveAt(args);
    const rec = normalizeRecurrence(args.recurrence);
    const recurrence = rec.ok ? rec.rule : null;
    const job = scheduleJob({ text: args.text, at: at.toISOString(), recurrence });
    const recText = recurrence ? ` (repeats ${humanRecurrence(recurrence)})` : '';
    return `Reminder set for ${humanTime(at)}${recText}: ${job.text}.`;
  },

  describe(args) {
    return `Set a reminder: "${args.text}"${args.recurrence ? ` (${args.recurrence})` : ''}.`;
  }
};
