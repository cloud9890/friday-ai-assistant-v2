/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — CONTROL MEDIA (play/pause/skip)
   ========================================================================== */

import { execFile } from 'child_process';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';

export default {
  name: 'control_media',
  description: 'Play/pause or skip media playing on the computer.',
  parameters: {
    type: 'object',
    properties: { action: { type: 'string', enum: ['play', 'pause', 'next', 'prev'] } },
    required: ['action']
  },
  risk: RISK.LOW,
  permissions: [PERMISSION.CONTROL_MEDIA],
  confirmation: CONFIRMATION.NONE,

  execute(args) {
    const action = String(args.action || 'play');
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
};
