/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — READ CLIPBOARD
   Reads text from the OS clipboard (Windows / macOS / Linux, shell: false)
   and automatically scrubs credential-like patterns via audit.js so API keys
   or private keys on the clipboard are never sent raw to an external LLM.
   ========================================================================== */

import { execFile } from 'child_process';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { scrubSecrets } from '../security/audit.js';

const MAX_CLIP_CHARS = 8000;
const TIMEOUT_MS = 5000;

function tryExec(cmd, args, execFileImpl = execFile) {
  return new Promise((resolve) => {
    execFileImpl(cmd, args, { timeout: TIMEOUT_MS, windowsHide: true, shell: false, maxBuffer: 512_000 }, (err, stdout) => {
      if (err) resolve({ ok: false, error: err.message });
      else resolve({ ok: true, text: String(stdout ?? '') });
    });
  });
}

export async function readOsClipboard({ platform = process.platform, execFileImpl = execFile } = {}) {
  if (platform === 'win32') {
    return tryExec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-Clipboard -Raw'], execFileImpl);
  }
  if (platform === 'darwin') {
    return tryExec('pbpaste', [], execFileImpl);
  }
  // Linux: try Wayland wl-paste, then xclip, then xsel
  for (const [cmd, args] of [
    ['wl-paste', ['--no-newline']],
    ['xclip', ['-selection', 'clipboard', '-o']],
    ['xsel', ['--clipboard', '--output']]
  ]) {
    const r = await tryExec(cmd, args, execFileImpl);
    if (r.ok) return r;
  }
  return { ok: false, error: 'no clipboard utility found (install wl-clipboard, xclip, or xsel)' };
}

export default {
  name: 'read_clipboard',
  description: 'Reads text currently on the system clipboard so you can summarize, format, explain, or save it. Automatically redacts detected API keys, JWTs, or private keys.',
  parameters: { type: 'object', properties: {} },
  risk: RISK.MEDIUM,
  permissions: [PERMISSION.CLIPBOARD_READ],
  confirmation: CONFIRMATION.NONE,

  async execute() {
    const res = await readOsClipboard();
    if (!res.ok) return `Clipboard unavailable: ${res.error}`;
    const raw = res.text.trim();
    if (!raw) return 'The clipboard is empty (or contains non-text data).';

    const { text: scrubbed, redactedCount } = scrubSecrets(raw);
    const truncated = scrubbed.length > MAX_CLIP_CHARS;
    const body = truncated ? `${scrubbed.slice(0, MAX_CLIP_CHARS)}\n…[truncated]` : scrubbed;
    const warning = redactedCount > 0
      ? `[Security: ${redactedCount} credential pattern${redactedCount === 1 ? '' : 's'} automatically redacted]\n`
      : '';
    return `${warning}Clipboard text (${raw.length} chars):\n${body}`;
  }
};
