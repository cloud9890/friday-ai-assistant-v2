/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — WRITE CLIPBOARD (confirmation required)
   Copies text onto the OS clipboard via stdin piping with shell: false.
   ========================================================================== */

import { spawn } from 'child_process';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';

const MAX_WRITE_CHARS = 32000;
const TIMEOUT_MS = 5000;

function pipeToCmd(cmd, args, text, spawnImpl = spawn) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val) => { if (!settled) { settled = true; resolve(val); } };
    let proc;
    try {
      proc = spawnImpl(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'], shell: false, windowsHide: true });
    } catch (e) {
      return done({ ok: false, error: e.message });
    }
    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      done({ ok: false, error: 'timed out' });
    }, TIMEOUT_MS);
    let stderr = '';
    proc.stderr?.on('data', d => { stderr += String(d); });
    proc.on('error', (err) => { clearTimeout(timer); done({ ok: false, error: err.message }); });
    proc.on('close', (code) => {
      clearTimeout(timer);
      done(code === 0 ? { ok: true } : { ok: false, error: stderr.trim() || `exit code ${code}` });
    });
    proc.stdin.end(text, 'utf8');
  });
}

export async function writeOsClipboard(text, { platform = process.platform, spawnImpl = spawn } = {}) {
  const payload = String(text ?? '').slice(0, MAX_WRITE_CHARS);
  if (platform === 'win32') {
    return pipeToCmd('clip.exe', [], payload, spawnImpl);
  }
  if (platform === 'darwin') {
    return pipeToCmd('pbcopy', [], payload, spawnImpl);
  }
  for (const [cmd, args] of [
    ['wl-copy', []],
    ['xclip', ['-selection', 'clipboard', '-i']],
    ['xsel', ['--clipboard', '--input']]
  ]) {
    const r = await pipeToCmd(cmd, args, payload, spawnImpl);
    if (r.ok) return r;
  }
  return { ok: false, error: 'no clipboard utility found (install wl-clipboard, xclip, or xsel)' };
}

export default {
  name: 'write_clipboard',
  description: 'Copies text to the user\'s system clipboard. Requires confirmation.',
  parameters: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'Text to copy onto the clipboard' }
    },
    required: ['text']
  },
  risk: RISK.MEDIUM,
  permissions: [PERMISSION.CLIPBOARD_WRITE],
  confirmation: CONFIRMATION.ALWAYS,

  describe(args) {
    const preview = String(args.text || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    return `Copy ${String(args.text || '').length} chars to clipboard: "${preview}${String(args.text || '').length > 80 ? '…' : ''}".`;
  },

  async execute(args) {
    const text = String(args.text ?? '');
    if (!text) return 'Error: text is required.';
    const res = await writeOsClipboard(text);
    if (!res.ok) return `Error: could not write clipboard (${res.error}).`;
    return `Copied ${text.length} characters to the clipboard.`;
  }
};
