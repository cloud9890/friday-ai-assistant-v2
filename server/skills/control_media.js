/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — CONTROL MEDIA (Windows / macOS / Linux)
   ========================================================================== */

import { execFile } from 'child_process';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';

function tryCmd(cmd, args) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout: 8000, shell: false }, (err) => resolve(!err));
  });
}

export default {
  name: 'control_media',
  description: 'Play/pause or skip media playing on the computer (Windows, macOS, and Linux).',
  parameters: {
    type: 'object',
    properties: { action: { type: 'string', enum: ['play', 'pause', 'next', 'prev'] } },
    required: ['action']
  },
  risk: RISK.LOW,
  permissions: [PERMISSION.CONTROL_MEDIA],
  confirmation: CONFIRMATION.NONE,

  async execute(args) {
    const action = String(args.action || 'play');

    if (process.platform === 'win32') {
      const vk = action === 'next' ? 176 : action === 'prev' ? 177 : 179;
      const psScript = `
        $code = @"
        using System.Runtime.InteropServices;
        public class Keyboard {
            [DllImport("user32.dll")]
            public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, int dwExtraInfo);
        }
"@
        Add-Type -TypeDefinition $code -ErrorAction SilentlyContinue
        [Keyboard]::keybd_event(${vk}, 0, 0, 0)
        [Keyboard]::keybd_event(${vk}, 0, 2, 0)`;
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', psScript],
        { windowsHide: true, timeout: 10000 },
        (err) => { if (err) console.warn('Media control failed:', err.message); }
      );
      return `Media control executed (${action}).`;
    }

    if (process.platform === 'darwin') {
      const cmdMap = { play: 'playpause', pause: 'pause', next: 'next track', prev: 'previous track' };
      const appleAction = cmdMap[action] || 'playpause';
      const script = `if application "Spotify" is running then
  tell application "Spotify" to ${appleAction}
else if application "Music" is running then
  tell application "Music" to ${appleAction}
end if`;
      const ok = await tryCmd('osascript', ['-e', script]);
      return ok ? `Media control executed (${action}).` : 'Error: macOS media control failed.';
    }

    // Linux: MPRIS via playerctl
    const pcMap = { play: 'play-pause', pause: 'pause', next: 'next', prev: 'previous' };
    const ok = await tryCmd('playerctl', [pcMap[action] || 'play-pause']);
    return ok ? `Media control executed (${action}).` : 'Error: playerctl not found or no active media player.';
  }
};
