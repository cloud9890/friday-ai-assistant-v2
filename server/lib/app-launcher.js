/* ==========================================================================
   F.R.I.D.A.Y. // SERVER LIB — APP LAUNCHER
   ========================================================================== */

import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { homeDir } from './paths.js';

export const APP_EXECUTABLES = {
  'notepad': 'notepad.exe',
  'calculator': 'calc.exe',
  'calc': 'calc.exe',
  'vscode': 'code',
  'vs code': 'code',
  'code': 'code',
  'explorer': 'explorer.exe',
  'file explorer': 'explorer.exe',
  'chrome': 'chrome.exe',
  'browser': 'chrome.exe',
  'task manager': 'taskmgr.exe',
  'cmd': 'cmd.exe',
  'command prompt': 'cmd.exe',
  'powershell': 'powershell.exe',
  'paint': 'mspaint.exe',
  'word': 'winword.exe',
  'excel': 'excel.exe',
  'snipping tool': 'snippingtool.exe'
};

/* --- Start Menu / UWP cache ---------------------------------------------
   Windows Store and installed apps have no .lnk shortcut FRIDAY can resolve.
   At server boot we cache the Get-StartApps listing (name -> AppUserModelID)
   so app-policy can resolve names like "spotify" or "telegram" synchronously
   into shell: targets. The cache holds names only — never paths or args. */
let startAppsCache = null;

export function primeStartAppsCache() {
  if (process.platform !== 'win32') return;
  execFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', 'Get-StartApps | ConvertTo-Json -Compress'],
    { windowsHide: true, timeout: 20000 },
    (err, stdout) => {
      if (err || !stdout) return;
      try {
        const data = JSON.parse(stdout);
        const items = Array.isArray(data) ? data : [data];
        const map = new Map();
        for (const item of items) {
          if (item && item.Name && item.AppID && String(item.AppID).includes('!')) {
            map.set(String(item.Name).toLowerCase().trim(), String(item.AppID));
          }
        }
        startAppsCache = map;
        console.log(`  📋 Cached ${map.size} Start Menu apps for launch resolution`);
      } catch (e) { /* keep whatever cache existed */ }
    }
  );
}

export function findStartApp(appName) {
  if (!startAppsCache) return null;
  const clean = String(appName).toLowerCase().trim();
  if (clean.length < 2) return null;
  if (startAppsCache.has(clean)) return `shell:AppsFolder\\${startAppsCache.get(clean)}`;
  const hits = [...startAppsCache.entries()].filter(([name]) => name.includes(clean));
  return hits.length === 1 ? `shell:AppsFolder\\${hits[0][1]}` : null;
}

export function findAppShortcut(appName) {
  const clean = String(appName || '').toLowerCase().trim();
  if (clean.length < 2) return null;
  const pathsToSearch = [
    path.join(homeDir, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.ALLUSERSPROFILE || 'C:\\ProgramData', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(homeDir, 'Desktop'),
    path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop')
  ];

  function searchDir(dirPath) {
    if (!fs.existsSync(dirPath)) return null;
    try {
      const files = fs.readdirSync(dirPath, { withFileTypes: true });
      for (const file of files) {
        if (file.isDirectory()) {
          const res = searchDir(path.join(dirPath, file.name));
          if (res) return res;
        } else if (file.name.toLowerCase().includes(clean) && file.name.toLowerCase().endsWith('.lnk')) {
          return path.join(dirPath, file.name);
        }
      }
    } catch(e) {}
    return null;
  }

  for (const dir of pathsToSearch) {
    const match = searchDir(dir);
    if (match) return match;
  }
  return null;
}

const MAC_APP_NAMES = {
  'notepad.exe': 'TextEdit',
  'calc.exe': 'Calculator',
  'code': 'Visual Studio Code',
  'chrome.exe': 'Google Chrome',
  'explorer.exe': 'Finder'
};

const LINUX_BINARIES = {
  'notepad.exe': 'gedit',
  'calc.exe': 'gnome-calculator',
  'code': 'code',
  'chrome.exe': 'google-chrome',
  'explorer.exe': 'xdg-open'
};

export function launchInInteractiveSession(target) {
  return new Promise((resolve) => {
    const val = String(target);
    if (process.platform === 'darwin') {
      const isUrl = /^https?:\/\//i.test(val);
      const args = isUrl ? [val] : ['-a', MAC_APP_NAMES[val.toLowerCase()] || val];
      execFile('open', args, { timeout: 10000 }, (err) => resolve(!err));
      return;
    }
    if (process.platform !== 'win32') {
      if (/^https?:\/\//i.test(val)) {
        execFile('xdg-open', [val], { timeout: 10000 }, (err) => resolve(!err));
        return;
      }
      const bin = LINUX_BINARIES[val.toLowerCase()] || val.replace(/\.exe$/i, '');
      const args = bin === 'xdg-open' ? [homeDir] : [];
      execFile(bin, args, { timeout: 10000 }, (err) => resolve(!err));
      return;
    }

    // UWP apps launch through the shell: namespace via explorer.
    if (val.startsWith('shell:')) {
      execFile('explorer.exe', [val], { timeout: 10000 }, (err) => {
        if (err) console.warn(`  ❌ Launch failed for "${val}":`, err.message);
        resolve(!err);
      });
      return;
    }

    // PowerShell resolves .lnk shortcuts and .cmd shims (e.g. VS Code's `code`),
    // which a bare execFile cannot. The target is handed over as an environment
    // variable and read as $env:FRIDAY_LAUNCH, so it never becomes command text
    // and a quote in a shortcut name cannot inject (M5).
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', 'Start-Process -FilePath $env:FRIDAY_LAUNCH'],
      { timeout: 10000, windowsHide: true, env: { ...process.env, FRIDAY_LAUNCH: val } },
      (err) => {
        if (err) {
          console.warn(`  ❌ Launch failed for "${val}":`, err.message);
          // Last resort: let the shell namespace open the path (still argv-only).
          execFile('explorer.exe', [val], { timeout: 10000 }, (err2) => {
            resolve(!err2);
          });
        } else {
          console.log(`  ✅ Launched: "${val}"`);
          resolve(true);
        }
      }
    );
  });
}
