import { test } from 'node:test';
import assert from 'node:assert/strict';
import { browserDriver, desktopDriver, BROWSER_DRIVERS, DESKTOP_DRIVERS } from '../../server/computer/drivers.js';

test('computer driver selection is an allowlist with conservative legacy defaults', () => {
  assert.equal(browserDriver(), BROWSER_DRIVERS.PUPPETEER);
  assert.equal(desktopDriver(), DESKTOP_DRIVERS.UIA);
  assert.equal(browserDriver('agent-browser'), BROWSER_DRIVERS.AGENT_BROWSER);
  assert.equal(desktopDriver('agent-desktop'), DESKTOP_DRIVERS.AGENT_DESKTOP);
  assert.equal(browserDriver('cdp'), BROWSER_DRIVERS.PUPPETEER);
  assert.equal(desktopDriver('shell'), DESKTOP_DRIVERS.UIA);
});
