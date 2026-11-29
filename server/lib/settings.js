/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — RUNTIME SETTINGS STORE
   Persists non-secret user preferences in data/settings.json so the HUD
   Settings drawer can switch AI providers/models, voice options, and briefing
   preferences live without editing .env or restarting Vite.
   API keys NEVER live here — they stay strictly in server-side .env.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const ALLOWED_PROVIDERS = new Set(['openrouter', 'groq', 'ollama']);

const DEFAULTS = Object.freeze({
  primaryProvider: null,     // null -> follow .env AI_PROVIDER
  aiProvider: null,          // alias kept in sync with primaryProvider
  openrouterModel: null,     // null -> follow .env OPENROUTER_MODEL
  groqModel: null,           // null -> follow .env GROQ_MODEL
  ollamaUrl: null,           // null -> follow .env OLLAMA_BASE_URL
  ollamaModel: null,         // null -> follow .env OLLAMA_MODEL
  elevenlabsVoiceId: null,   // null -> follow .env ELEVENLABS_VOICE_ID
  ttsChunking: true,         // sentence-chunked streaming TTS
  wakeWord: 'friday',
  briefingLocation: '',      // optional city name for Daily Briefing weather
  visionOcr: false           // opt-in vision OCR when indexing images
});

function settingsFile() {
  return path.join(process.cwd(), 'data', 'settings.json');
}

export function loadSettings() {
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsFile(), 'utf8'));
    const out = { ...DEFAULTS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
    out.primaryProvider = out.primaryProvider || out.aiProvider || null;
    out.aiProvider = out.primaryProvider;
    return out;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(patch = {}) {
  const current = loadSettings();
  const next = { ...current };

  const providerIn = ('primaryProvider' in patch) ? patch.primaryProvider
    : (('aiProvider' in patch) ? patch.aiProvider : undefined);
  if (providerIn !== undefined) {
    const v = providerIn ? String(providerIn).toLowerCase().trim() : null;
    if (v === null || ALLOWED_PROVIDERS.has(v)) {
      next.primaryProvider = v;
      next.aiProvider = v;
    }
  }
  if ('openrouterModel' in patch) {
    const v = patch.openrouterModel ? String(patch.openrouterModel).trim().slice(0, 120) : null;
    next.openrouterModel = v || null;
  }
  if ('groqModel' in patch) {
    const v = patch.groqModel ? String(patch.groqModel).trim().slice(0, 120) : null;
    next.groqModel = v || null;
  }
  if ('ollamaUrl' in patch) {
    const raw = patch.ollamaUrl ? String(patch.ollamaUrl).trim().slice(0, 160) : '';
    if (!raw) {
      next.ollamaUrl = null;
    } else {
      try {
        const u = new URL(raw);
        if (u.protocol === 'http:' || u.protocol === 'https:') next.ollamaUrl = u.origin;
      } catch { /* ignore malformed URL */ }
    }
  }
  if ('ollamaModel' in patch) {
    const v = patch.ollamaModel ? String(patch.ollamaModel).trim().slice(0, 120) : null;
    next.ollamaModel = v || null;
  }
  if ('elevenlabsVoiceId' in patch) {
    const v = patch.elevenlabsVoiceId ? String(patch.elevenlabsVoiceId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64) : null;
    next.elevenlabsVoiceId = v || null;
  }
  if ('ttsChunking' in patch) {
    next.ttsChunking = Boolean(patch.ttsChunking);
  }
  if ('wakeWord' in patch) {
    const v = String(patch.wakeWord || '').toLowerCase().replace(/[^a-z0-9 ]/g, '').trim().slice(0, 24);
    if (v.length >= 2) next.wakeWord = v;
  }
  if ('briefingLocation' in patch) {
    next.briefingLocation = String(patch.briefingLocation || '').replace(/[^a-zA-Z0-9 ,.-]/g, '').trim().slice(0, 80);
  }
  if ('visionOcr' in patch) {
    next.visionOcr = Boolean(patch.visionOcr);
  }

  const file = settingsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return next;
}

/** Merges saved non-secret overrides onto a base server env snapshot. */
export function applySettingsToEnv(baseEnv = {}) {
  const s = loadSettings();
  const merged = { ...baseEnv };
  const prov = s.primaryProvider || s.aiProvider;
  if (prov) merged.AI_PROVIDER = prov;
  if (s.openrouterModel) merged.OPENROUTER_MODEL = s.openrouterModel;
  if (s.groqModel) merged.GROQ_MODEL = s.groqModel;
  if (s.ollamaUrl) merged.OLLAMA_BASE_URL = s.ollamaUrl;
  if (s.ollamaModel) merged.OLLAMA_MODEL = s.ollamaModel;
  if (s.elevenlabsVoiceId) merged.ELEVENLABS_VOICE_ID = s.elevenlabsVoiceId;
  return merged;
}

export function settingsFilePath() {
  return settingsFile();
}
