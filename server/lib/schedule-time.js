/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — SCHEDULE TIME
   One place that turns a reminder/task request into a concrete instant,
   validates recurrence rules, computes next occurrences, and formats speech.
   The kernel certifies the time (SCHEDULE_WRITE) before a skill ever calls
   resolveAt, so a malformed or past time cannot get here.
   ========================================================================== */

const MIN_INTERVAL_MIN = 5;
const MAX_INTERVAL_HOURS = 168; // 1 week

/**
 * Resolves the requested instant from either a relative delay or a clock time.
 * @param {{when?: string, delay_minutes?: number}} args
 * @returns {Date} Invalid when neither form is usable.
 */
export function resolveAt(args = {}) {
  if (typeof args.delay_minutes === 'number' && Number.isFinite(args.delay_minutes)) {
    return new Date(Date.now() + args.delay_minutes * 60000);
  }
  return new Date(Date.parse(args.when));
}

/**
 * Normalizes and validates an optional recurrence rule.
 * Supported:
 *   - "daily"
 *   - "weekdays" (Mon-Fri)
 *   - "hourly"
 *   - "every <N> hours" / "every_<N>_hours" (1..168)
 *   - "every <N> minutes" / "every_<N>_minutes" (5..1440)
 *
 * Returns `{ ok: true, rule: string|null }` or `{ ok: false, reason: string }`.
 */
export function normalizeRecurrence(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, rule: null };
  if (typeof raw !== 'string') return { ok: false, reason: 'recurrence must be a string' };
  const s = raw.toLowerCase().trim().replace(/[\s-]+/g, '_');
  if (s === 'none' || s === 'once') return { ok: true, rule: null };
  if (s === 'daily' || s === 'every_day') return { ok: true, rule: 'daily' };
  if (s === 'weekdays' || s === 'every_weekday') return { ok: true, rule: 'weekdays' };
  if (s === 'hourly' || s === 'every_hour') return { ok: true, rule: 'hourly' };

  const hm = /^every_(\d+)_hours?$/.exec(s);
  if (hm) {
    const n = Number(hm[1]);
    if (n < 1 || n > MAX_INTERVAL_HOURS) {
      return { ok: false, reason: `recurring hour interval must be between 1 and ${MAX_INTERVAL_HOURS}` };
    }
    return { ok: true, rule: `every_${n}_hours` };
  }

  const mm = /^every_(\d+)_minutes?$/.exec(s);
  if (mm) {
    const n = Number(mm[1]);
    if (n < MIN_INTERVAL_MIN || n > 1440) {
      return { ok: false, reason: `recurring minute interval must be between ${MIN_INTERVAL_MIN} and 1440` };
    }
    return { ok: true, rule: `every_${n}_minutes` };
  }

  return {
    ok: false,
    reason: 'recurrence must be "daily", "weekdays", "hourly", "every <N> hours", or "every <N> minutes"'
  };
}

/**
 * Computes the next firing Date strictly after `nowMs` for a validated rule.
 */
export function nextOccurrence(baseDate, rule, nowMs = Date.now()) {
  if (!rule) return null;
  const base = new Date(baseDate);
  if (Number.isNaN(base.getTime())) return null;

  const next = new Date(base.getTime());
  const advanceOnce = () => {
    if (rule === 'daily') {
      next.setDate(next.getDate() + 1);
    } else if (rule === 'weekdays') {
      do { next.setDate(next.getDate() + 1); } while (next.getDay() === 0 || next.getDay() === 6);
    } else if (rule === 'hourly') {
      next.setTime(next.getTime() + 3600_000);
    } else {
      const hm = /^every_(\d+)_hours$/.exec(rule);
      if (hm) next.setTime(next.getTime() + Number(hm[1]) * 3600_000);
      else {
        const mm = /^every_(\d+)_minutes$/.exec(rule);
        if (mm) next.setTime(next.getTime() + Number(mm[1]) * 60_000);
        else return false;
      }
    }
    return true;
  };

  let guard = 0;
  do {
    if (!advanceOnce()) return null;
    guard++;
  } while (next.getTime() <= nowMs && guard < 1000);

  return next;
}

/** Human-readable time: time-only today, weekday + time otherwise. */
export function humanTime(date) {
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  return date.toLocaleString(undefined, sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

export function humanRecurrence(rule) {
  if (!rule) return '';
  if (rule === 'daily') return 'daily';
  if (rule === 'weekdays') return 'on weekdays';
  if (rule === 'hourly') return 'every hour';
  return rule.replace(/_/g, ' ');
}
