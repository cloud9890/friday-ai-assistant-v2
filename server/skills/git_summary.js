/* ==========================================================================
   F.R.I.D.A.Y. // SKILL — GIT WORKSPACE SUMMARY
   Read-only structured summary of a local Git repository inside allowed read
   roots: current branch, porcelain status, diff stat, and recent commits.
   Invokes `git` directly with shell: false.
   ========================================================================== */

import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { RISK, CONFIRMATION, PERMISSION } from '../security/risk.js';
import { resolveIndexTarget } from '../lib/knowledge.js';

const TIMEOUT_MS = 10000;

function runGit(cwd, args, execFileImpl = execFile) {
  return new Promise((resolve) => {
    execFileImpl(
      'git',
      args,
      { cwd, timeout: TIMEOUT_MS, windowsHide: true, shell: false, maxBuffer: 200_000 },
      (err, stdout, stderr) => {
        if (err) resolve({ ok: false, error: (stderr || err.message || '').trim() });
        else resolve({ ok: true, out: String(stdout || '').trim() });
      }
    );
  });
}

export async function summarizeGitRepo(repoDir, { limit = 5, execFileImpl = execFile } = {}) {
  const count = Math.max(1, Math.min(20, Number(limit) || 5));
  const [branch, status, diffStat, log] = await Promise.all([
    runGit(repoDir, ['rev-parse', '--abbrev-ref', 'HEAD'], execFileImpl),
    runGit(repoDir, ['status', '--short'], execFileImpl),
    runGit(repoDir, ['diff', '--stat'], execFileImpl),
    runGit(repoDir, ['log', `-n${count}`, '--oneline'], execFileImpl)
  ]);

  if (!branch.ok) {
    return { ok: false, error: branch.error || 'Not a git repository' };
  }

  return {
    ok: true,
    branch: branch.out,
    status: status.ok ? status.out : '',
    diffStat: diffStat.ok ? diffStat.out : '',
    commits: log.ok ? log.out : ''
  };
}

export default {
  name: 'git_summary',
  description: 'Returns a structured read-only Git summary (branch, modified files, diff stat, recent commits) for a local repository inside an allowed folder.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Path to the Git repository inside Home/Desktop/Documents' },
      commits: { type: 'number', description: 'Number of recent commits to include (1-20, default 5)' }
    },
    required: ['path']
  },
  risk: RISK.LOW,
  permissions: [PERMISSION.READ_FILES],
  confirmation: CONFIRMATION.NONE,
  schedulable: true,

  policyHints(args) {
    const dir = resolveIndexTarget(args.path);
    if (!dir) return { __policyError: 'path to a local repository is required' };
    return { __readDirs: [dir] };
  },

  describe(args) {
    return `Inspect Git status & commits in "${args.path}".`;
  },

  async execute(args, ctx, hints) {
    const dir = Array.isArray(hints.__readDirs) ? hints.__readDirs[0] : null;
    if (!dir || !fs.existsSync(dir)) return `Error: repository folder "${dir || args.path}" does not exist.`;

    const res = await summarizeGitRepo(path.resolve(dir), { limit: args.commits || 5 });
    if (!res.ok) return `Error: ${res.error}`;

    const lines = [
      `Repository: ${dir}`,
      `Branch: ${res.branch}`,
      `Working tree: ${res.status ? `\n${res.status}` : 'clean'}`,
      res.diffStat ? `Diff stat:\n${res.diffStat}` : null,
      res.commits ? `Recent commits:\n${res.commits}` : null
    ].filter(Boolean);
    return lines.join('\n\n');
  }
};
