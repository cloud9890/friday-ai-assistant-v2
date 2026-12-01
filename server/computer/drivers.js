/* ==========================================================================
   F.R.I.D.A.Y. // COMPUTER DRIVERS — CONFIGURATION
   --------------------------------------------------------------------------
   Feature flags intentionally keep the proven Puppeteer/UIA implementations
   as defaults. The Vercel drivers are opt-in until an owner runs their local
   setup and accepts the broader computer-use capability.
   ========================================================================== */

import { readEnv } from '../lib/env.js';
import { agentBrowserInstalled } from './agent-browser.js';
import { agentDesktopInstalled } from './agent-desktop.js';

export const BROWSER_DRIVERS = Object.freeze({
  PUPPETEER: 'puppeteer',
  AGENT_BROWSER: 'agent-browser'
});

export const DESKTOP_DRIVERS = Object.freeze({
  UIA: 'uia',
  AGENT_DESKTOP: 'agent-desktop'
});

function configured(value, allowed, fallback) {
  const normalized = String(value || '').trim().toLowerCase();
  return allowed.has(normalized) ? normalized : fallback;
}

export function browserDriver(override = undefined) {
  return configured(
    override === undefined ? readEnv('FRIDAY_BROWSER_DRIVER') : override,
    new Set(Object.values(BROWSER_DRIVERS)),
    BROWSER_DRIVERS.PUPPETEER
  );
}

export function desktopDriver(override = undefined) {
  return configured(
    override === undefined ? readEnv('FRIDAY_DESKTOP_DRIVER') : override,
    new Set(Object.values(DESKTOP_DRIVERS)),
    DESKTOP_DRIVERS.UIA
  );
}

/** Safe to expose through diagnostics: no credentials, profiles or paths. */
export function computerDriverStatus() {
  const selectedBrowser = browserDriver();
  const selectedDesktop = desktopDriver();
  return {
    browser: {
      selected: selectedBrowser,
      installed: agentBrowserInstalled(),
      setup: selectedBrowser === BROWSER_DRIVERS.AGENT_BROWSER
        ? 'Run npm run setup:agent-browser once to install Chrome for Testing.' : null
    },
    desktop: {
      selected: selectedDesktop,
      installed: agentDesktopInstalled(),
      platform: process.platform,
      setup: selectedDesktop === DESKTOP_DRIVERS.AGENT_DESKTOP
        ? 'Run npx agent-desktop status and grant the OS accessibility permission if requested.' : null
    }
  };
}
