# F.R.I.D.A.Y. — Stark Tactical AI Assistant

A local-first, security-hardened AI desktop and web assistant wrapped in a Stark-inspired tactical HUD. F.R.I.D.A.Y. runs a server-side ReAct agent loop backed by **47 built-in skills**, a **Model Context Protocol (MCP)** stdio bridge, **hybrid BM25 + vector RAG**, default **Puppeteer / Windows UIA** automation plus opt-in **Vercel agent-browser / agent-desktop** accessibility drivers, voice wake-word / push-to-talk / streaming TTS, and a **fail-closed policy kernel**.

Every metric, file action, and automation result is real — there is no simulated telemetry or client-side secret exposure.

---

## Highlights

- **Cloud-First AI with Automatic Local Fallback** — Routes chat, tool calling, vision, STT, and TTS through same-origin `/api/*` server middleware (`OpenRouter` → `Groq` → local `Ollama`), keeping all API keys strictly server-side.
- **Fail-Closed Policy Kernel** — Every built-in skill and MCP tool is authorized, schema-validated, argument-sanitized, and logged to `data/audit.jsonl`. Destructive and privileged operations pause for an explicit HUD **CONFIRM** bound to a single-use UUID token.
- **47 Built-In Skills + Live MCP Bridge** — Filesystem editing and recoverable soft-trash, recurring reminders and scheduled tasks, named multi-step routines, clipboard scrubbing, Git/code/test tooling, Daily Briefings, browser & desktop automation, plus dynamic stdio MCP server integration.
- **Hybrid Knowledge Base (RAG)** — Reciprocal Rank Fusion combining semantic embeddings with BM25 lexical search over `.txt`, `.md`, `.pdf`, `.docx`, `.xlsx`, `.pptx`, HTML, and source code (plus opt-in Vision OCR for images), with background indexing progress, cancellation, and live folder watching.
- **High-Fidelity Computer Drivers (Opt-In)** — Vercel's `agent-browser` and `agent-desktop` provide snapshot-qualified accessibility refs, action verification, and isolated sessions. FRIDAY wraps them in a fixed-command adapter: no model shell, CDP attachment, cookies, storage, clipboard, downloads, app launches, or unrestricted physical input.
- **Stark Tactical HUD (v5)** — Multi-session chat with Markdown export, safe DOM-built Markdown rendering with code copy buttons, drag-and-drop / paste multimodal attachments, always-on wake word + Mic Mute + Push-to-Talk (`Ctrl+Space`) + Stop (`Esc`) + sentence-chunked streaming TTS, live host telemetry, persisted audit viewer, inline memory CRUD, and a **Control Center** drawer.

---

## Architecture

```text
┌───────────────────────────────────────────────────────────────────────────┐
│  Browser HUD  (index.html · app.js · js/* · js/hud/*)                     │
│  Sessions · Safe Markdown · Attachments · Voice / TTS · Telemetry · Modal │
└───────────────────────────────┬───────────────────────────────────────────┘
                                │ Same-Origin /api/*  (HttpOnly friday_sid)
┌───────────────────────────────▼───────────────────────────────────────────┐
│  Vite Middleware  (vite-plugin-ai.js · vite-plugin-agent.js)              │
│  Origin Guard · Canonical Session Auth · Bounded Body Parser · SSE Stream │
└───────────────┬───────────────────────────────┬───────────────────────────┘
                │                               │
┌───────────────▼───────────────┐ ┌─────────────▼───────────────────────────┐
│  AI / Media Proxy             │ │  ReAct Agent Loop  (server/agent/)      │
│  OpenRouter · Groq · Ollama   │ │  Intent Booster · Untrusted Framing     │
│  Vision · Whisper STT · TTS   │ │  UUID Confirm / Resume · Attachments    │
└───────────────────────────────┘ └─────────────┬───────────────────────────┘
                                                │
┌───────────────────────────────────────────────▼───────────────────────────┐
│  Policy Kernel  (server/security/)                                        │
│  Path · Network/SSRF · App · Command (shell:false) · MCP · Audit Scrubbing│
└───────┬───────────────────┬───────────────────────┬───────────────────────┘
        │                   │                       │
┌───────▼───────┐   ┌───────▼───────────┐   ┌───────▼───────────────────────┐
│ 47 Skills     │   │ MCP Stdio Client  │   │ Subsystems (server/lib/)      │
│ Files · Git   │   │ Dynamic mcp__*    │   │ Hybrid RAG · Soft-Trash       │
│ Web · Desktop │   │ Tool Discovery    │   │ Scheduler · Memory · Routines │
└───────────────┘   └───────────────────┘   └───────────────────────────────┘
```

---

## Quick Start

### Prerequisites

- **Node.js `>= 22.0.0`** (uses native `fetch`, `node:test`, ESM, and the optional `agent-browser` driver)
- At least one AI backend:
  - **OpenRouter** API key (recommended cloud primary), **Groq** API key (optional chat fallback + Whisper STT + vision fallback), and/or
  - **Ollama** running locally on `http://localhost:11434`

### Installation & Run

```bash
# 1. Install dependencies
npm install

# 2. Configure server-side environment variables
cp .env.example .env
# Edit .env with your OPENROUTER_API_KEY (and optional GROQ / ELEVENLABS / OLLAMA settings)

# 3. Start F.R.I.D.A.Y. locally on http://localhost:5173
npm run dev
```

Open `http://localhost:5173` in a Chromium-based browser (Chrome/Edge/Brave recommended for Web Speech API + screen capture).

### Optional: High-Fidelity Computer Drivers

The safe defaults remain Puppeteer for web automation and Windows UIA for desktop automation. To use the bundled Vercel drivers, install Chrome for Testing once and opt in explicitly:

```bash
npm run setup:agent-browser

# .env
FRIDAY_BROWSER_DRIVER=agent-browser
FRIDAY_DESKTOP_DRIVER=agent-desktop
```

`agent-browser` always uses a dedicated FRIDAY session; it does not attach to your everyday Chrome profile or expose CDP, cookies, storage, browser auth state, uploads, downloads, or JavaScript evaluation to the model. `agent-desktop` is accessibility-tree based on Windows, macOS, and Linux; run `npx agent-desktop status` after enabling it and grant only the OS accessibility permission it requests. FRIDAY exposes neither driver’s launch, shell, clipboard, notification, unrestricted raw keyboard/mouse, or system-surface commands.

### Production Build & Tests

```bash
# Run the full test suite (350+ tests; suppresses OS toast popups)
FRIDAY_NO_TOAST=1 npm test

# Build the production frontend bundle
npm run build

# Preview the production build with the same API middleware
npm run preview
```

---

## Configuration

All secrets live exclusively in `.env` on the server. `vite.config.js` refuses to boot if any `VITE_*` variable resembles a secret so credentials can never be bundled into client JavaScript.

| Variable | Purpose | Default |
| --- | --- | --- |
| `AI_PROVIDER` | Primary provider (`openrouter`, `groq`, `ollama`) | `openrouter` |
| `OPENROUTER_API_KEY` | OpenRouter API key (server-side only) | — |
| `OPENROUTER_MODEL` | Default OpenRouter chat/agent model | `nvidia/nemotron-3-ultra-550b-a55b:free` |
| `OPENROUTER_BASE_URL` | Override OpenAI-compatible base URL | `https://openrouter.ai/api/v1` |
| `GROQ_API_KEY` | Optional Groq fallback for chat, Whisper STT, and vision | — |
| `GROQ_MODEL` | Groq fallback chat model | `llama-3.3-70b-versatile` |
| `STT_MODEL` | Groq Whisper transcription model | `whisper-large-v3-turbo` |
| `VISION_PROVIDER` / `VISION_MODEL` | Screen & image attachment vision analysis backend | `openrouter` |
| `ELEVENLABS_API_KEY` / `ELEVENLABS_VOICE_ID` | Optional ElevenLabs TTS (falls back to browser `speechSynthesis`) | — |
| `OLLAMA_BASE_URL` / `OLLAMA_MODEL` | Local Ollama endpoint & fallback model | `http://localhost:11434` / `llama3.1` |
| `OLLAMA_EMBED_MODEL` | Optional Ollama embeddings model for RAG (falls back to local embedder) | `nomic-embed-text` |
| `WEB_AGENT_HEADLESS` | Set to `1` to run Puppeteer Chrome headlessly | visible window |
| `FRIDAY_BROWSER_DRIVER` | Browser backend: `puppeteer` or opt-in `agent-browser` | `puppeteer` |
| `FRIDAY_BROWSER_SESSION` | Isolated `agent-browser` session namespace | `friday` |
| `FRIDAY_DESKTOP_DRIVER` | Desktop backend: Windows `uia` or opt-in `agent-desktop` | `uia` |
| `FRIDAY_DESKTOP_SESSION` | Isolated `agent-desktop` ref namespace | `friday` |
| `FRIDAY_NO_TOAST` | Set to `1` to disable native OS toast popups | `0` |
| `FRIDAY_AGENT_TIMEOUT_MS` | Wall-clock timeout per agent turn in ms | `180000` |
| `FRIDAY_EXTRA_WRITE_ROOTS` / `FRIDAY_EXTRA_READ_ROOTS` | Path-delimiter-separated extra allowed directories | — |
| `FRIDAY_EXTRA_APP_DIRS` | Extra directories permitted for desktop app launches | — |
| `FRIDAY_EXTRA_BLOCKED_HOSTS` | Comma-separated extra hosts blocked in the web agent | — |

Non-secret runtime overrides (primary provider, model IDs, Ollama URL, ElevenLabs voice ID) can also be adjusted live in the HUD **Control Center** and are persisted to `data/settings.json`.

---

## HUD Features & Controls

### Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `Enter` | Send command / message |
| `Shift + Enter` | Insert newline in composer |
| `Ctrl + Space` | Toggle Push-to-Talk microphone capture |
| `Esc` | Immediately stop active agent stream & cancel TTS speech |
| `Ctrl + V` | Paste screenshots or images directly as multimodal attachments |

### Interface Modules

- **Chat & Session Manager** — Switch between persistent chat sessions, create or delete threads, and export any conversation as Markdown (`.md`). Assistant output is rendered via a DOM-only Markdown renderer with language-labeled code blocks and copy buttons.
- **Multimodal Attachments** — Attach up to 5 images or text/code files per turn via drag-and-drop, clipboard paste, or the file picker. Images are analyzed through the vision proxy; text attachments are injected with untrusted-data delimiters.
- **Voice Loop & Audio Visualizer** — Always-on wake word (`"Friday, ..."`), header **Mic Mute**, **Push-to-Talk**, barge-in (`"Friday, stop"`), live Web Audio `AnalyserNode` arc reactor visualizer, and sentence-chunked streaming TTS.
- **Host Telemetry & Diagnostics** — Live OS CPU load, RAM (`used/total GB`), disk usage, uptime, battery, network latency, and real diagnostic checks.
- **Directives & Named Routines** — Server-backed Directives shared between HUD checkboxes and voice commands (with automatic migration from legacy `localStorage`), plus multi-step app/URL/delay Routines.
- **Schedule & Run History** — View pending one-shot and recurring jobs, snooze (`+10m`) or cancel inline, and review execution history.
- **Knowledge Core** — Index folders asynchronously with live progress/cancellation, toggle live folder watching for automatic re-indexing, and remove indexed sources.
- **Memory Core & Audit Viewer** — Add, edit, or delete long-term facts inline; inspect and filter persisted policy decisions (`ALL / ALLOW / DENY`) directly from `data/audit.jsonl`.
- **Control Center Modal** — Centralized drawer for **Runtime Settings**, **MCP Servers** (add/test/connect/remove stdio servers), and **Soft-Trash Recovery** (restore or empty deleted items).

---

## Built-In Skill Catalog (47 Skills)

Every skill is self-describing in `server/skills/` and declares its OpenAI schema, risk tier, permissions, confirmation requirement, and policy hints.

| Category | Skills |
| --- | --- |
| **Files & Documents** | `list_dir`, `search_local_files`, `read_file`, `write_file`, `edit_file`, `move_path`, `create_folder`, `delete_path` *(soft-trash by default)*, `restore_deleted_file`, `create_document` (`.docx`), `organize_files`, `zip_folder`, `convert_image` |
| **Knowledge Base (RAG)** | `index_folder`, `search_knowledge`, `ask_my_document` |
| **Web & Desktop Automation** | `inspect_and_interact_web` *(Puppeteer fallback or opt-in agent-browser accessibility refs, popup/URL policy)*, `search_web_summary`, `search_web_app`, `control_desktop_app` *(Windows UIA fallback or opt-in cross-platform agent-desktop refs)*, `analyze_screen`, `open_desktop_app`, `execute_macro` |
| **Developer & System** | `git_summary`, `search_code`, `run_tests`, `run_command` *(`shell: false`)*, `read_clipboard` *(secret-scrubbed)*, `write_clipboard`, `fetch_system_status`, `fetch_battery_status`, `get_current_time`, `change_system_volume`, `control_media`, `play_media` |
| **Productivity & Scheduling** | `set_reminder`, `schedule_task` *(14 read-only schedulable skills)*, `list_tasks`, `cancel_task`, `send_notification`, `manage_directives`, `manage_routines`, `run_routine`, `daily_briefing` |
| **Memory** | `remember_fact`, `recall_facts`, `forget_fact` |

---

## MCP (Model Context Protocol) Integration

F.R.I.D.A.Y. includes a built-in stdio MCP client (`server/lib/mcp-client.js`) managed via the HUD Control Center or `/api/mcp/servers`:

- Servers are persisted in `data/mcp-servers.json` and spawned directly with `shell: false`.
- Shell executables (`bash`, `sh`, `cmd`, `powershell`, `pwsh`, etc.) are hard-blocked at both configuration and spawn time.
- Discovered tools are exposed to the agent as `mcp__<serverId>__<toolName>`, authorized by `kernel.authorize()` under `mcp:call`, confirmation-gated unless explicitly marked `readOnly`, audited, and wrapped in untrusted-data framing.

---

## Security Model

F.R.I.D.A.Y. treats the LLM as an untrusted caller and enforces defense in depth across every boundary:

- **Local-Only Auth**: `origin-guard.js` blocks non-loopback `Host` headers and cross-site `Origin` headers; `authentication.js` requires a per-process `HttpOnly`, `SameSite=Strict` `friday_sid` session cookie on all `/api/*` routes (exempting only exact canonical `/api/health` and `/api/auth/session`).
- **Filesystem Sandboxing**: Reads/writes are confined to allowed user roots (Desktop/Documents/Home) with symlink resolution via `realpathSync`, rejecting UNC paths, Alternate Data Streams, reserved Windows device names, `.env*`, and credential paths (`.ssh`, `.aws`, `.git/config`, `.npmrc`, keys/certs).
- **Network & Browser Isolation**: `safe-fetch` validates resolved DNS IPs against loopback/private/link-local/metadata CIDRs across every redirect; the web agent blocks cloud metadata, FRIDAY's own ports, Ollama, and sensitive auth/banking hosts on every navigation, click, reload, and popup. The opt-in `agent-browser` adapter rechecks active and popup/tab destinations after every state-changing action and closes its dedicated session on a policy violation.
- **Computer Driver Containment**: Vercel native CLIs run through fixed allowlisted commands with `shell: false`, a minimal non-secret environment, bounded stdin/stdout, per-command timeouts, semantic snapshot refs, and temporary screenshot cleanup. Their wide CLI surfaces are not model-accessible.
- **Execution Safety**: `run_command` and `run_tests` execute with `shell: false` and strict verb/flag rules; `control_desktop_app` and `execute_macro` hard-block terminals, shells, and credential dialogs.
- **Audit & Secret Scrubbing**: Every authorization event is logged to `data/audit.jsonl` with secrets redacted (GitHub PATs, AWS keys, Slack tokens, JWTs, PEM blocks, OpenAI/OpenRouter keys).

See [`SECURITY.md`](./SECURITY.md) for the complete threat model and policy details.

---

## Local HTTP API Overview

All `/api/*` endpoints (except canonical `GET /api/health` and `POST /api/auth/session`) require a valid `friday_sid` session cookie and same-origin loopback headers:

- **Core AI & Agent**: `POST /api/agent` (SSE stream + confirmation resume), `POST /api/chat`, `POST /api/stt`, `POST /api/tts`, `GET /api/health`, `POST /api/auth/session`
- **Sessions & Memory**: `/api/sessions` (`GET`, `POST`, `PATCH`, `DELETE`, `GET /:id/export`), `/api/memory` (`GET`, `POST`, `PATCH`, `DELETE`)
- **Productivity & Schedule**: `/api/directives`, `/api/routines`, `/api/tasks` (`GET`, `POST /:id/snooze`, `DELETE`, `GET /history`), `/api/notifications`
- **Knowledge & Background Jobs**: `/api/knowledge/stats`, `/api/knowledge/index`, `/api/knowledge/index-async`, `/api/knowledge/search`, `/api/knowledge/watch`, `/api/knowledge/remove`, `/api/jobs` (`GET`, `POST /:id/cancel`)
- **System & Control Center**: `/api/telemetry`, `/api/audit`, `/api/settings`, `/api/mcp/servers`, `/api/trash`

---

## Cross-Platform Support

| Capability | Windows 10 / 11 | macOS | Linux |
| --- | :---: | :---: | :---: |
| AI chat, ReAct loop, 47 skills, MCP, Hybrid RAG, Puppeteer Web Agent, HUD | Full | Full | Full |
| Optional `agent-browser` accessibility driver | Full | Full | Full |
| App launching (`open_desktop_app`) | Start Menu / Explorer | `open -a` | `xdg-open` |
| Native OS Notifications | WinRT Toast | `osascript` | `notify-send` |
| Clipboard (`read_clipboard` / `write_clipboard`) | PowerShell | `pbpaste` / `pbcopy` | `wl-paste`/`xclip` |
| Volume & Media Control | PowerShell / WASAPI | `osascript` | `pactl`/`wpctl`/`amixer` + `playerctl` |
| `zip_folder` & `convert_image` | PowerShell / `.NET` | `zip` / `sips` | `zip` / `magick` / `ffmpeg` |
| Default Native Window UI Automation (`control_desktop_app`) | Full (Windows UIA) | Unsupported (honest error) | Unsupported (honest error) |
| Optional `agent-desktop` accessibility driver | Full (UI Automation) | Full (AX API; grant Accessibility) | Full (AT-SPI; supported desktop session) |

---

## Project Structure

```text
├── index.html, style.css, app.js                  # Stark Tactical HUD v5 entrypoint & coordinator
├── js/                                            # Client modules (ui-manager, sound-fx, markdown, voice, ai-client, directives, diagnostics, telemetry, screen, visualizer)
│   └── hud/                                       # Modular HUD controllers (sessions-attachments, panels, control-center)
├── vite.config.js                                 # Vite config + client secret-exposure guard
├── vite-plugin-ai.js                              # /api/chat, /api/stt, /api/tts, /api/health
├── vite-plugin-agent.js                           # Agent middleware entrypoint (security guards, lifecycles, route composition)
├── server/
│   ├── routes/                                    # Modular HTTP routes (agent-sse, workspace-routes, automation-routes, system-routes, route-utils)
│   ├── agent/                                     # ReAct loop, tool schemas, intent booster, system prompt
│   ├── middleware/                                # origin-guard, authentication, api-auth
│   ├── security/                                  # kernel, risk, permissions, path/network/app/command policies, audit
│   ├── skills/                                    # Registry + 47 self-describing skill modules
│   ├── memory/                                    # Persistent facts & episodic log
│   ├── lib/                                       # Shared atomic json-store, RAG vector-store, extractors, MCP client, scheduler, sessions, directives, routines, trash, telemetry, settings, task-queue, volume.ps1
│   ├── computer/                                  # Fixed-command adapters for opt-in agent-browser / agent-desktop
│   ├── web-agent/                                 # Puppeteer browser session, ARIA snapshotter, popup/URL policy
│   └── desktop-agent/                             # Windows UIA PowerShell bridge
└── test/                                          # Node built-in test suites (agent, lib, memory, security, skills, web-agent)
```

Runtime data (`data/`) and environment files (`.env`) are gitignored by default.
