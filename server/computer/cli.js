/* ==========================================================================
   F.R.I.D.A.Y. // COMPUTER DRIVERS — FIXED-CLI RUNNER
   --------------------------------------------------------------------------
   The model never receives a shell or a CLI name. Driver adapters below this
   module choose a fixed executable and a fixed command grammar, then use this
   runner with shell:false and a minimal inherited environment.
   ========================================================================== */

import { spawn } from 'child_process';

export const MAX_CLI_OUTPUT_BYTES = 2 * 1024 * 1024;
export const MAX_CLI_INPUT_BYTES = 128 * 1024;
export const DEFAULT_CLI_TIMEOUT_MS = 30_000;

const SAFE_ENV_KEYS = [
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH',
  'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'TMPDIR',
  'LANG', 'LC_ALL', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME'
];

export class ComputerDriverError extends Error {
  constructor(code, message, { retry = 'never', cause = null } = {}) {
    super(String(message || 'Computer driver failed'));
    this.name = 'ComputerDriverError';
    this.code = code || 'DRIVER_ERROR';
    this.retry = retry;
    this.cause = cause || undefined;
  }
}

/**
 * The upstream binaries do not need FRIDAY API keys or model-provider
 * credentials. Passing only OS/runtime variables narrows the blast radius of
 * a compromised native dependency while still letting it find its own state,
 * browser, and desktop accessibility services.
 */
export function buildComputerCliEnv(source = process.env) {
  const env = {};
  for (const key of SAFE_ENV_KEYS) {
    if (typeof source[key] === 'string' && source[key]) env[key] = source[key];
  }
  return env;
}

function clippedErrorText(text) {
  return String(text || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
}

/** Strictly parse one JSON object emitted by a driver. Never scan arbitrary
 * output for a JSON-looking substring: accepting an injected log line would
 * blur the protocol boundary. */
export function parseDriverJson(stdout, driver = 'computer driver') {
  const raw = String(stdout || '').trim();
  if (!raw) throw new ComputerDriverError('EMPTY_OUTPUT', `${driver} produced no JSON output`);
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('root value is not an object');
    }
    return parsed;
  } catch (error) {
    throw new ComputerDriverError('MALFORMED_OUTPUT', `${driver} returned malformed JSON: ${error.message}`);
  }
}

/**
 * Run one fixed command without a shell. `args` are built only by a driver
 * adapter; callers cannot provide an executable or arbitrary command string.
 * Text for desktop set-value/type is piped through stdin so it does not appear
 * in a process list.
 */
export function runComputerCli(executable, args = [], options = {}) {
  if (typeof executable !== 'string' || !executable) {
    return Promise.reject(new ComputerDriverError('CONFIGURATION', 'Computer driver executable is not configured'));
  }
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) {
    return Promise.reject(new ComputerDriverError('INVALID_COMMAND', 'Computer driver command arguments are invalid'));
  }

  const timeoutMs = Number.isFinite(options.timeoutMs)
    ? Math.max(1, Math.min(Math.trunc(options.timeoutMs), 60_000))
    : DEFAULT_CLI_TIMEOUT_MS;
  const stdin = options.stdin === undefined || options.stdin === null ? '' : String(options.stdin);
  if (Buffer.byteLength(stdin, 'utf8') > MAX_CLI_INPUT_BYTES) {
    return Promise.reject(new ComputerDriverError('INPUT_TOO_LARGE', 'Computer driver text input exceeds 128 KiB'));
  }

  const spawnImpl = options.spawnImpl || spawn;
  return new Promise((resolve, reject) => {
    let child;
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let timer = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };
    const append = (which, chunk) => {
      const text = chunk.toString('utf8');
      if (which === 'stdout') stdout += text;
      else stderr += text;
      if (Buffer.byteLength(stdout, 'utf8') + Buffer.byteLength(stderr, 'utf8') > MAX_CLI_OUTPUT_BYTES) {
        try { child.kill('SIGKILL'); } catch { /* best effort */ }
        finish(reject, new ComputerDriverError('OUTPUT_TOO_LARGE', 'Computer driver output exceeds 2 MiB'));
      }
    };

    try {
      child = spawnImpl(executable, args, {
        shell: false,
        windowsHide: true,
        cwd: process.cwd(),
        env: options.env || buildComputerCliEnv(),
        stdio: ['pipe', 'pipe', 'pipe']
      });
    } catch (error) {
      finish(reject, new ComputerDriverError('START_FAILED', `Computer driver could not start: ${error.message}`, { cause: error }));
      return;
    }

    timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* best effort */ }
      finish(reject, new ComputerDriverError('TIMEOUT', `Computer driver exceeded its ${timeoutMs} ms limit`, { retry: 'safe' }));
    }, timeoutMs);

    child.once('error', (error) => {
      finish(reject, new ComputerDriverError('START_FAILED', `Computer driver could not start: ${error.message}`, { cause: error }));
    });
    child.stdout?.on('data', chunk => append('stdout', chunk));
    child.stderr?.on('data', chunk => append('stderr', chunk));
    child.once('close', (code, signal) => {
      if (settled) return;
      if (timedOut) {
        return finish(reject, new ComputerDriverError('TIMEOUT', `Computer driver exceeded its ${timeoutMs} ms limit`, { retry: 'safe' }));
      }
      if (code !== 0) {
        const detail = clippedErrorText(stderr) || clippedErrorText(stdout) || `exit code ${code}${signal ? ` (${signal})` : ''}`;
        return finish(reject, new ComputerDriverError('COMMAND_FAILED', `Computer driver command failed: ${detail}`));
      }
      return finish(resolve, { stdout, stderr, code, signal });
    });

    child.stdin?.once('error', () => {}); // a fast child may close stdin first
    child.stdin?.end(stdin, 'utf8');
  });
}
