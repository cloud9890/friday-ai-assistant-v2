/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — RUN TESTS (vetted test runners, confirmation-gated)
   Runs a project's test suite inside an allowed folder using vetted runners
   (npm test, node --test, pytest, cargo test, go test) with shell: false
   and returns a compact pass/fail summary.
   ========================================================================== */

import fs from 'fs';
import path from 'path';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { resolveIndexTarget } from '../lib/knowledge.js';
import { runCommand } from './run_command.js';

const RUNNERS = {
  npm: { command: 'npm', args: ['test'] },
  node: { command: 'node', args: ['--test'] },
  pytest: { command: 'pytest', args: ['-q'] },
  cargo: { command: 'cargo', args: ['test'] },
  go: { command: 'go', args: ['test', './...'] }
};

function detectRunner(dir, explicit) {
  if (explicit && RUNNERS[String(explicit).toLowerCase()]) {
    return String(explicit).toLowerCase();
  }
  if (fs.existsSync(path.join(dir, 'package.json'))) return 'npm';
  if (fs.existsSync(path.join(dir, 'pytest.ini')) || fs.existsSync(path.join(dir, 'pyproject.toml'))) return 'pytest';
  if (fs.existsSync(path.join(dir, 'Cargo.toml'))) return 'cargo';
  if (fs.existsSync(path.join(dir, 'go.mod'))) return 'go';
  return 'npm';
}

export default {
  name: 'run_tests',
  description: 'Runs a project\'s test suite (auto-detected or chosen: npm, node, pytest, cargo, go) inside an allowed folder and summarizes pass/fail output. Requires confirmation.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Project folder inside Home/Desktop/Documents' },
      runner: { type: 'string', enum: ['npm', 'node', 'pytest', 'cargo', 'go'], description: 'Optional explicit test runner' }
    },
    required: ['path']
  },
  risk: RISK.MEDIUM,
  permissions: [PERMISSION.READ_FILES],
  confirmation: CONFIRMATION.ALWAYS,

  policyHints(args) {
    const dir = resolveIndexTarget(args.path);
    if (!dir) return { __policyError: 'project folder path is required' };
    return { __readDirs: [dir] };
  },

  describe(args) {
    const dir = resolveIndexTarget(args.path) || args.path;
    const runner = args.runner || (dir && fs.existsSync(dir) ? detectRunner(dir) : 'npm');
    return `Run "${runner}" test suite in ${dir}.`;
  },

  async execute(args, ctx, hints) {
    const dir = Array.isArray(hints.__readDirs) ? hints.__readDirs[0] : null;
    if (!dir || !fs.existsSync(dir)) return `Error: folder "${dir || args.path}" does not exist.`;

    const key = detectRunner(dir, args.runner);
    const spec = RUNNERS[key];
    const result = await runCommand({ command: spec.command, args: spec.args, cwd: dir, timeoutMs: 60000 });
    if (result.notFound) return `Error: test runner "${spec.command}" is not installed on this machine.`;

    const combined = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    const tail = combined.length > 3500 ? `…[earlier output omitted]\n${combined.slice(-3500)}` : combined;
    const status = result.timedOut ? 'TIMED OUT' : (result.code === 0 ? 'PASSED' : `FAILED (exit ${result.code ?? '?'})`);
    return `Test run (${spec.command} ${spec.args.join(' ')}) in ${dir}: ${status}\n\n${tail || '(no output)'}`;
  }
};
