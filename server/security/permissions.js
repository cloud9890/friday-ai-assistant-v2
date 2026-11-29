/* ==========================================================================
   F.R.I.D.A.Y. // SECURITY — TOOL PERMISSION MODEL
   The capability table is GENERATED from the skill registry
   (server/skills/): every skill declares its own risk, permissions and
   confirmation mode, so nothing can ship ungated. This module adds endpoint
   mapping and argument validation on top.
   ========================================================================== */

import { RISK, CONFIRMATION, PERMISSION } from './risk.js';
import { capabilityTable } from '../skills/registry.js';

export { PERMISSION };

const TOOL_SECURITY = capabilityTable();
export { TOOL_SECURITY, RISK, CONFIRMATION };

/** Active HTTP routes that dispatch directly to a skill via the kernel. */
export const ENDPOINT_TO_TOOL = {
  '/api/knowledge/index': 'index_folder',
  '/api/knowledge/search': 'search_knowledge'
};

/** Endpoints that carry no direct skill authority or go through the agent loop. */
export const PUBLIC_ENDPOINTS = [
  '/api/auth/session',
  '/api/health',
  '/api/chat',
  '/api/tts',
  '/api/stt',
  '/api/agent',
  '/api/memory',
  '/api/tasks',
  '/api/knowledge/stats',
  '/api/notifications'
];

export function getToolMetadata(name) {
  return TOOL_SECURITY[name] || null;
}

export function metadataForEndpoint(pathname) {
  const key = ENDPOINT_TO_TOOL[pathname];
  return key ? { key, meta: TOOL_SECURITY[key] } : null;
}

/**
 * Validates the shape of model-supplied arguments against the metadata schema.
 * Only the declared fields survive, so unexpected keys never reach executors.
 * Supports plain type strings ('string' | 'number' | 'boolean' | 'array' | 'object')
 * and descriptor objects ({ type, enum, required }).
 *
 * @returns {{ok: boolean, clean?: object, reason?: string}}
 */
export function validateInput(schema, args) {
  if (!schema) return { ok: true, clean: {} };
  const source = (args && typeof args === 'object' && !Array.isArray(args)) ? args : {};

  const clean = {};
  for (const [field, spec] of Object.entries(schema)) {
    const descriptor = (spec && typeof spec === 'object') ? spec : { type: spec };
    const type = descriptor.type;
    const value = source[field];

    if (value === undefined) {
      if (descriptor.required) {
        return { ok: false, reason: `field "${field}" is required` };
      }
      continue;
    }

    if (type === 'string' && typeof value !== 'string') {
      return { ok: false, reason: `field "${field}" must be a string` };
    }
    if (type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) {
      return { ok: false, reason: `field "${field}" must be a finite number` };
    }
    if (type === 'boolean' && typeof value !== 'boolean') {
      return { ok: false, reason: `field "${field}" must be a boolean` };
    }
    if (type === 'array' && !Array.isArray(value)) {
      return { ok: false, reason: `field "${field}" must be an array` };
    }
    if (type === 'object' && (!value || typeof value !== 'object' || Array.isArray(value))) {
      return { ok: false, reason: `field "${field}" must be an object` };
    }
    if (Array.isArray(descriptor.enum) && !descriptor.enum.includes(value)) {
      return { ok: false, reason: `field "${field}" must be one of: ${descriptor.enum.join(', ')}` };
    }
    clean[field] = value;
  }
  return { ok: true, clean };
}
