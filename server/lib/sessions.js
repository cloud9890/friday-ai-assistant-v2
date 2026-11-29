/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — PERSISTENT CHAT SESSIONS
   Persists conversation sessions in data/sessions.json so chat history
   survives reloads, supports multiple conversations, search, and Markdown
   export. Atomic PID+random writes prevent torn files.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const MAX_SESSIONS = 100;
const MAX_MESSAGES_PER_SESSION = 200;
const MAX_TITLE_CHARS = 120;
const MAX_CONTENT_CHARS = 32000;

function sessionsFile() {
  return path.join(process.cwd(), 'data', 'sessions.json');
}

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(sessionsFile(), 'utf8'));
    return { sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [] };
  } catch {
    return { sessions: [] };
  }
}

function persist(store) {
  const file = sessionsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function makeId() {
  return `sess_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function deriveTitle(messages, fallback = 'New Session') {
  const firstUser = (messages || []).find(m => m && m.role === 'user' && typeof m.content === 'string' && m.content.trim());
  if (!firstUser) return fallback;
  const cleaned = firstUser.content.replace(/\s+/g, ' ').trim();
  return cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned;
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-MAX_MESSAGES_PER_SESSION)
    .map(m => ({
      role: m.role,
      content: m.content.slice(0, MAX_CONTENT_CHARS),
      meta: typeof m.meta === 'string' ? m.meta.slice(0, 120) : undefined,
      ts: m.ts || new Date().toISOString()
    }));
}

export function listSessions({ query = '' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  const { sessions } = load();
  const filtered = q
    ? sessions.filter(s =>
        String(s.title || '').toLowerCase().includes(q) ||
        (s.messages || []).some(m => String(m.content || '').toLowerCase().includes(q))
      )
    : sessions;
  return filtered
    .slice()
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .map(s => ({
      id: s.id,
      title: s.title,
      messageCount: (s.messages || []).length,
      preview: ((s.messages || []).slice(-1)[0]?.content || '').slice(0, 100),
      createdAt: s.createdAt,
      updatedAt: s.updatedAt
    }));
}

export function getSession(id) {
  if (!id) return null;
  const { sessions } = load();
  return sessions.find(s => s.id === id) || null;
}

export function createSession({ title = 'New Session', messages = [] } = {}) {
  const store = load();
  const cleanMsgs = sanitizeMessages(messages);
  const now = new Date().toISOString();
  const session = {
    id: makeId(),
    title: String(title || '').trim().slice(0, MAX_TITLE_CHARS) || deriveTitle(cleanMsgs),
    messages: cleanMsgs,
    createdAt: now,
    updatedAt: now
  };
  store.sessions.unshift(session);
  if (store.sessions.length > MAX_SESSIONS) {
    store.sessions = store.sessions.slice(0, MAX_SESSIONS);
  }
  persist(store);
  return session;
}

export function saveSession(id, { title, messages } = {}) {
  const store = load();
  const idx = store.sessions.findIndex(s => s.id === id);
  const now = new Date().toISOString();

  if (idx === -1) {
    return createSession({ title, messages });
  }

  const existing = store.sessions[idx];
  const nextMessages = messages !== undefined ? sanitizeMessages(messages) : existing.messages;
  const autoTitle = existing.title === 'New Session' ? deriveTitle(nextMessages, existing.title) : existing.title;
  const nextTitle = title !== undefined && String(title).trim()
    ? String(title).trim().slice(0, MAX_TITLE_CHARS)
    : autoTitle;

  const updated = {
    ...existing,
    title: nextTitle,
    messages: nextMessages,
    updatedAt: now
  };
  store.sessions[idx] = updated;
  persist(store);
  return updated;
}

export function appendToSession(id, entries = []) {
  const existing = getSession(id);
  const base = existing ? existing.messages : [];
  const merged = [...base, ...sanitizeMessages(entries)].slice(-MAX_MESSAGES_PER_SESSION);
  if (!existing) return createSession({ messages: merged });
  return saveSession(id, { messages: merged });
}

export function deleteSession(id) {
  const store = load();
  const before = store.sessions.length;
  store.sessions = store.sessions.filter(s => s.id !== id);
  if (store.sessions.length === before) return false;
  persist(store);
  return true;
}

export function exportSessionMarkdown(id) {
  const s = getSession(id);
  if (!s) return null;
  const lines = [
    `# ${s.title || 'F.R.I.D.A.Y. Session'}`,
    '',
    `- **Session ID:** \`${s.id}\``,
    `- **Created:** ${s.createdAt}`,
    `- **Updated:** ${s.updatedAt}`,
    '',
    '---',
    ''
  ];
  for (const m of s.messages || []) {
    const who = m.role === 'user' ? 'Boss' : 'F.R.I.D.A.Y.';
    const meta = m.meta ? ` _(${m.meta})_` : '';
    lines.push(`### ${who}${meta}`, '', m.content, '');
  }
  return lines.join('\n');
}

export function sessionsFilePath() {
  return sessionsFile();
}
