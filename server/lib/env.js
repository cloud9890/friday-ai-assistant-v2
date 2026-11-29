/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — ENVIRONMENT ACCESS
   Single, server-side reader for configuration values.
   Phase 1 / S1: secrets are read here and never forwarded to the client.
   ========================================================================== */

import fs from 'fs';
import path from 'path';

const ENV_FILES = ['.env', '.env.local', '.env.development', '.env.development.local'];

function parseDotEnvFile(filePath) {
  const out = {};
  let raw;
  try { raw = fs.readFileSync(filePath, 'utf-8'); } catch { return out; }
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
    if (key) out[key] = val;
  }
  return out;
}

/**
 * Loads .env files using Vite-compatible precedence (.env < .env.local <
 * .env.development < .env.development.local < process.env).
 */
export function loadDotEnv(rootDir = process.cwd()) {
  const merged = {};
  for (const name of ENV_FILES) {
    Object.assign(merged, parseDotEnvFile(path.resolve(rootDir, name)));
  }
  return merged;
}

/**
 * Reads a server-side environment value.
 * Precedence: process.env -> .env.development.local -> .env.development -> .env.local -> .env.
 * Returns null when unset. Never logs the value.
 */
export function readEnv(name) {
  const fromProcess = process.env[name];
  if (typeof fromProcess === 'string' && fromProcess.trim()) return fromProcess.trim();
  const fromFiles = loadDotEnv()[name];
  if (typeof fromFiles === 'string' && fromFiles.trim()) return fromFiles.trim();
  return null;
}
