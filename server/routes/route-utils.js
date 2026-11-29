/* ==========================================================================
   F.R.I.D.A.Y. // ROUTES — SHARED REQUEST & POLICY HELPERS
   ========================================================================== */

import { sendJson } from '../lib/http-utils.js';
import { authorize } from '../security/kernel.js';
import { policyHints, executeSkill } from '../skills/registry.js';

/** Query params of a connect request, regardless of what the mount stripped. */
export function queryOf(req) {
  const raw = String(req.originalUrl || req.url || '');
  const q = raw.indexOf('?');
  return new URLSearchParams(q === -1 ? '' : raw.slice(q + 1));
}

/** Decoded path segments after the mount point, stripped of query string. */
export function subPathSegments(req) {
  const raw = String(req.url || '/').split('?')[0];
  return raw
    .split('/')
    .filter(Boolean)
    .map(seg => {
      try { return decodeURIComponent(seg); } catch { return seg; }
    });
}

/**
 * Runs a skill from a HUD endpoint through the SAME kernel the agent uses —
 * UI endpoints never bypass policy authorization.
 */
export async function runAuthorisedSkill(name, args, res) {
  const hints = policyHints(name, args);
  const decision = authorize({ tool: name, args, actor: 'ui', ...hints });
  if (decision.decision !== 'allow' || decision.confirmation !== 'none') {
    return sendJson(res, 403, { error: decision.reason || 'denied by policy' });
  }
  try {
    const reply = await executeSkill(name, decision.clean || args, hints, {});
    return sendJson(res, 200, { reply: String(reply ?? '') });
  } catch (e) {
    return sendJson(res, 500, { error: e.message });
  }
}
