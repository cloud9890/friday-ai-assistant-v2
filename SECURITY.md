# F.R.I.D.A.Y. Security Model

F.R.I.D.A.Y. is a **local-only** AI desktop and browser assistant. Because the
model can request real filesystem, desktop, command, and browser actions, the
server enforces a defense-in-depth policy boundary — the LLM is treated as an
untrusted caller, never as an authority.

## Threat Boundaries

1. **Secrets never leave the server**
   - Provider keys (`OPENROUTER_API_KEY`, `GROQ_API_KEY`, `ELEVENLABS_API_KEY`,
     `VISION_API_KEY`) are loaded strictly server-side via `server/lib/env.js`.
   - `vite.config.js` refuses to boot if any `VITE_*` variable matches a
     secret-like name so API keys cannot be bundled into client JavaScript.

2. **Local-only HTTP boundary (`server/middleware/`)**
   - `origin-guard.js` rejects non-loopback `Host` headers (DNS rebinding
     protection) and cross-site `Origin` headers on `/api/*`.
   - `authentication.js` enforces an `HttpOnly`, `SameSite=Strict`
     `friday_sid` session cookie minted per process lifetime via
     `POST /api/auth/session` (protected by the origin guard).
   - API path checks normalize case, percent-encoding, and path traversal so
     only canonical `/api/health` and `/api/auth/session` routes are accessible
     without a session cookie.
   - Request bodies are strictly size-bounded (`server/lib/http-utils.js`) and
     reject malformed JSON (`400`) or oversized payloads (`413`).

3. **Central Policy Kernel (`server/security/kernel.js`)**
   - Every skill declares its risk tier, permission bits, confirmation mode,
     and `policyHints(args)` in `server/skills/`.
   - The kernel validates argument types/enums, strips unknown keys into
     `decision.clean`, enforces every domain policy, and **fails closed**
     whenever a capability is unknown, hints carry `__policyError`, or
     required file/network/app hints are missing.
   - Destructive or privileged actions (`delete_path`, `run_command` mutations,
     sensitive desktop actions, etc.) pause the agent loop and require an
     explicit user confirmation click in the HUD using a single-use random UUID
     token bound to the frozen, certified `decision.clean` arguments.
   - Every decision (allow, confirm, deny, confirm-accepted, confirm-cancelled)
     is appended to `data/audit.jsonl` with secrets redacted and targets hashed.

4. **Domain Policies**
   - **Filesystem (`path-policy.js`)**: Writes/deletes are restricted to
     Desktop and Documents (plus `FRIDAY_EXTRA_WRITE_ROOTS`); reads to
     Desktop, Documents, and Home. Symlinks are resolved with `realpathSync`
     to block root escapes. UNC paths, NUL bytes, Alternate Data Streams (`:`),
     Windows trailing-dot/space names, reserved device names (`CON`, `NUL`,
     `COM1`, ...), all `.env*` files, and credential stores (`.ssh`, `.aws`,
     `.git/config`, `.npmrc`, `.pem`/`.key`/`.pfx`, browser databases) are
     denied.
   - **Commands (`command-policy.js`, `run_command.js`)**: Executes directly
     with `shell: false` (no `cmd.exe` or `powershell.exe` interpolation).
     Shells, privilege/persistence utilities, and dangerous flags (`git diff
     --no-index`, `--output`, `npm --registry`, `ping -t`, etc.) are denied or
     confirmation-gated; `.exe`/`.cmd`/`.bat`/`.ps1` suffixes are normalized
     before matching.
   - **Network & Web Agent (`network-policy.js`, `safe-fetch.js`, `server/web-agent/`)**:
     `safe-fetch` resolves DNS and verifies every returned IP against private/
     loopback/link-local/metadata ranges before connecting and across every
     redirect hop. The browser agent blocks non-HTTP(S) schemes, cloud
     metadata endpoints (`169.254.169.254`, `metadata.google.internal`),
     FRIDAY's own ports (`5173`, `4173`) and Ollama (`11434`), trailing-dot
     FQDN bypasses, and sensitive account/banking origins — re-checking the
     landed URL after every navigation, click, submit, reload, or popup.
   - **Desktop Automation (`app-policy.js`, `server/desktop-agent/`)**:
     Hard-blocks shell/terminal/interpreter windows (`cmd`, `powershell`,
     `pwsh`, `wt`, `Windows Terminal`, `Git Bash`, `wsl`, `python`, `node`,
     etc.) and security/credential dialogs in both the kernel and the UIA
     bridge.
   - **Scheduled Tasks (`scheduler.js`, `scheduled-task.js`)**: Only skills
     explicitly marked `schedulable: true` and `confirmation: 'none'` may run
     unattended; re-authorized through the kernel at fire time.
   - **MCP Servers (`server/lib/mcp-client.js`, `kernel.js`)**: Configured
     stdio MCP servers spawn directly with `shell: false` and reject denied
     shell executables (`bash`, `sh`, `cmd`, `powershell`, etc.). Every
     discovered tool (`mcp__<server>__<tool>`) requires dynamic kernel
     authorization (`PERMISSION.MCP_CALL`), defaults to `CONFIRMATION.ALWAYS`
     unless explicitly marked `readOnly`, is logged to `data/audit.jsonl`, and
     has its output wrapped via `frameUntrusted()`.
   - **Soft-Trash & Clipboard (`trash.js`, `read_clipboard.js`, `write_clipboard.js`)**:
     `delete_path` moves Desktop/Documents targets into `data/trash/` by default
     (still confirmation-gated) and `restore_deleted_file` re-validates the
     restore destination through `checkWritePath()`. `read_clipboard`
     automatically scrubs credentials (GitHub PATs, AWS keys, Slack tokens,
     JWTs, PEM blocks, OpenAI/OpenRouter keys) via `scrubSecrets()`, while
     `write_clipboard` requires explicit user confirmation.
   - **Saved Routines (`routines.js`, `run_routine.js`)**: Executing a saved
     routine expands its steps into `__steps` during `policyHints()` so the
     kernel re-validates every app/URL step against `app-policy` and
     `network-policy` before showing the confirmation prompt.
   - **Prompt Injection Defense (`server/agent/loop.js`)**: Untrusted tool
     outputs (web pages, files, attachments, MCP tool results, command output,
     desktop UI text) are wrapped in escaped delimiters (`frameUntrusted`) so
     external text cannot break out of tool-output framing.
   - **Safe Frontend Markdown (`js/markdown.js`)**: Assistant replies are
     rendered purely via DOM node construction (`createElement` / `textContent`)
     with URL scheme allowlisting (`http:`/`https:` only) — never raw `innerHTML`.

## Local Deployment Guidance

- Do **not** expose the Vite dev or preview server (`--host 0.0.0.0`) on an
  untrusted network; F.R.I.D.A.Y. is designed for `localhost` / `127.0.0.1`.
- Keep `.env` and `data/` out of version control (both are in `.gitignore`).
- Run `npm test` after any policy or skill modification to verify all security
  regression tests pass.
