/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — CHANGE SYSTEM VOLUME (Windows / macOS / Linux)
   ========================================================================== */

import { execFile } from 'child_process';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { runPowerShellScript } from './helpers.js';

const VOLUME_SCRIPT_PATH = fileURLToPath(new URL('../lib/volume.ps1', import.meta.url));

function tryCmd(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, shell: false, windowsHide: true }, (err) => resolve(!err));
  });
}

export default {
  name: 'change_system_volume',
  description: 'Changes the system audio volume (Windows, macOS, and Linux).',
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['volume-up', 'volume-down', 'volume-set', 'mute'] },
      amount: { type: 'number' }
    },
    required: ['action']
  },
  risk: RISK.LOW,
  permissions: [PERMISSION.CONTROL_VOLUME],
  confirmation: CONFIRMATION.NONE,

  async execute(args) {
    const action = String(args.action || 'mute');
    const rawAmount = args.amount !== undefined ? Number(args.amount) : NaN;
    const amount = Number.isFinite(rawAmount) ? Math.max(0, Math.min(100, Math.round(rawAmount))) : 10;

    if (process.platform === 'win32') {
      let arg = 'mute';
      if (action === 'volume-up') arg = 'up';
      else if (action === 'volume-down') arg = 'down';
      else if (action === 'volume-set') arg = 'set';
      const scriptPath = VOLUME_SCRIPT_PATH;
      if (!fs.existsSync(scriptPath)) return 'Error: volume control script is missing on the server.';
      runPowerShellScript(scriptPath, [arg, String(amount)]);
      return `System volume adjusted (${action}${args.amount !== undefined ? ` ${amount}` : ''}).`;
    }

    if (process.platform === 'darwin') {
      let script = 'set volume output muted (not (output muted of (get volume settings)))';
      if (action === 'volume-set') script = `set volume output volume ${amount}`;
      else if (action === 'volume-up') script = `set volume output volume ((output volume of (get volume settings)) + ${amount})`;
      else if (action === 'volume-down') script = `set volume output volume ((output volume of (get volume settings)) - ${amount})`;
      const ok = await tryCmd('osascript', ['-e', script]);
      return ok ? `System volume adjusted (${action}${args.amount !== undefined ? ` ${amount}` : ''}).` : 'Error: macOS volume adjustment failed.';
    }

    // Linux: PulseAudio/PipeWire pactl, fallback to ALSA amixer
    const pactlArgs = action === 'mute'
      ? ['set-sink-mute', '@DEFAULT_SINK@', 'toggle']
      : action === 'volume-set'
        ? ['set-sink-volume', '@DEFAULT_SINK@', `${amount}%`]
        : action === 'volume-up'
          ? ['set-sink-volume', '@DEFAULT_SINK@', `+${amount}%`]
          : ['set-sink-volume', '@DEFAULT_SINK@', `-${amount}%`];
    if (await tryCmd('pactl', pactlArgs)) {
      return `System volume adjusted (${action}${args.amount !== undefined ? ` ${amount}` : ''}).`;
    }
    const amixerArgs = action === 'mute'
      ? ['set', 'Master', 'toggle']
      : action === 'volume-set'
        ? ['set', 'Master', `${amount}%`]
        : action === 'volume-up'
          ? ['set', 'Master', `${amount}%+`]
          : ['set', 'Master', `${amount}%-`];
    if (await tryCmd('amixer', amixerArgs)) {
      return `System volume adjusted (${action}${args.amount !== undefined ? ` ${amount}` : ''}).`;
    }
    return 'Error: no audio mixer utility found on this system (install pulseaudio-utils or alsa-utils).';
  }
};
