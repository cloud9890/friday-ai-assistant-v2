# ⚡ F.R.I.D.A.Y. // Stark Tactical AI Assistant

A futuristic Stark-style tactical HUD that talks to a **real** AI model, runs a
**real** voice loop, and reports **real** device telemetry. Every simulated or
fictional value has been removed — when a source is unavailable the interface
says so instead of inventing data.

---

## What is real now

- **AI replies** — same-origin `/api/agent` + `/api/chat` proxy (keys stay
  server-side). **Flow: cloud first → local fallback** — the **cloud provider**
  (**OpenRouter** by default; any OpenAI-compatible endpoint) is
  always tried first; if it is unreachable, times out, errors, or is
  unconfigured, the proxy automatically retries the **local Ollama model** in
  the same request so the conversation keeps flowing. The reply reports which
  provider served it. Set `AI_PROVIDER=ollama` only to force local-first
  (offline work).
- **Agentic control of your PC (47 built-in skills + MCP)** — the model can
  run real tools through a kernel-gated agent loop (`/api/agent`): launch
  desktop apps, create folders, read/write/edit (`edit_file`) and move/rename
  (`move_path`) files, search files, create `.docx` documents, organize/zip/
  convert files, control volume/media, read/write clipboard (with secret
  scrubbing), inspect Git status/diff (`git_summary`), search source code
  (`search_code`), run project tests (`run_tests`), compile a **Daily Briefing**
  (`daily_briefing`), manage Directives & named **Routines**, and report live
  CPU/memory/disk/battery. **Deletions default to recoverable soft-trash
  (`restore_deleted_file` / Control Center Soft-Trash tab) and still require
  explicit CONFIRM in the UI.**
- **MCP (Model Context Protocol) bridge** — connect local stdio MCP servers
  from the HUD Control Center (`data/mcp-servers.json`). Every discovered MCP
  tool (`mcp__<server>__<tool>`) is dynamically authorized by the policy kernel
  (`mcp:call`, confirmation-gated unless explicitly marked read-only), audited,
  and wrapped with untrusted-output framing. Shell executables are hard-blocked.
- **Native app UI control** — `control_desktop_app` drives real Windows apps
  through the OS accessibility layer (UI Automation), with a computer-use
  discipline: list running apps, observe a window's semantic element tree
  (roles, names, values, states, advertised patterns), act on elements by
  index (`click`, `setValue`, `performAction`), and verify every effect from
  the read-back each action returns (`setValue` confirms the text actually
  landed; clicks report the new window title and keyboard focus). Window
  screenshots with vision analysis are the fallback for UIs the tree can't
  see. Shell windows (cmd/PowerShell) are hard-blocked from automation —
  both in the policy kernel and again at execution time.
- **Multi-session chat, Safe Markdown & Multimodal Attachments** — switch,
  create, delete, or export chat sessions as Markdown (`/api/sessions`).
  Assistant replies render safe DOM-built Markdown with syntax-labeled code
  blocks and one-click **Copy** buttons. Paste screenshots (`Ctrl+V`), drag and
  drop files, or click the attach icon to send images and code/text files
  directly into the conversation.
- **Long-term memory (with inline HUD CRUD)** — Friday remembers facts and
  preferences across restarts ("remember that…", "what do you remember about
  me?"), plus an episodic log of recent interactions. Add, edit, or delete
  stored facts directly in the MEMORY CORE HUD card.
- **Hybrid RAG Knowledge Base** — local semantic + BM25 Reciprocal Rank Fusion
  retrieval over `.txt`, `.md`, `.pdf`, `.docx`, `.xlsx`, `.pptx`, HTML, and
  code files, plus opt-in Vision OCR for images. Index any allowed folder
  asynchronously with live progress & cancellation, enable live folder watching
  to auto-re-index changes, and remove sources directly from the HUD.
- **Recurring schedules, Snooze & Run History** — Friday sets one-shot or
  recurring reminders and read-only scheduled tasks (`daily`, `weekdays`,
  `hourly`, `every N hours`) that persist in `data/jobs.json` and survive
  restarts. Snooze (+10m) or cancel jobs from the SCHEDULE card or toast alerts,
  and inspect past executions in the History tab.
- **Voice UX** — always-on wake word ("Friday…"), header **Mic Mute** toggle,
  **Push-to-Talk (`Ctrl+Space` or PTT button)**, visible **STOP** button (`Esc`
  or voice barge-in "Friday, stop"), and **sentence-chunked streaming TTS** so
  speech starts on the first completed sentence while the reply continues
  streaming.
- **Live Host Telemetry, Persisted Audit Log & Control Center** — real OS CPU,
  RAM, disk, and uptime meters (`/api/telemetry`), filterable persisted policy
  audit viewer (`ALL / ALLOW / DENY` from `data/audit.jsonl`), server-backed
  Directives (shared between HUD & voice with automatic legacy `localStorage`
  migration), named multi-step **Routines**, and a **Control Center** modal for
  live runtime settings, MCP server management, and Soft-Trash recovery.
- **Screen awareness** — toggle SHARE SCREEN in the header and Friday can see
  your display: "look at my screen and read this error".
- **Streaming responses** — replies stream in token-by-token and every tool
  run shows live status in the HUD, so nothing ever looks frozen.
- **Barge-in** — say "Friday, stop" while she is speaking and she shuts up
  mid-sentence.
- **Skill plugin system** — every capability is one file in `server/skills/`
  declaring its own schema, risk level and policy; the registry generates the
  tool catalog, the kernel permission table and execution dispatch from it.
- **Agentic web** — a real Puppeteer-driven Chrome window with a
  control-browser-style discipline: ARIA-grade snapshots (roles, accessible
  names, checked/selected/expanded states, iframe content) carry **stable
  element IDs** that survive DOM re-renders, so the model never mis-clicks a
  moved target. Actions use real mouse/keyboard events and wait on what the
  page actually does (navigation or network settle) instead of blind sleeps;
  `target="_blank"` popups are adopted automatically and every action returns
  an observation line (URL/title before → after) so the agent verifies its own
  effects. Coordinate clicks (`clickAt`) cover canvas/visual targets,
  `extract` reads article text, screenshots are vision-analysed, and a
  read-before-act / verify-after-every-action workflow is baked into the
  system prompt. Set `WEB_AGENT_HEADLESS=1` to hide the Chrome window.
- **Always-on wake word** — the mic is hot the moment the page loads (no
  button). Say **"Friday"** followed by your command — e.g. *"Friday, open
  notepad"* — or just *"Friday"* and speak within 8 seconds. Everything after
  the wake word goes through the agent and is acted on. F.R.I.D.A.Y. pauses
  listening while she speaks so she never hears her own voice.
- **Voice input** — Web Speech API `SpeechRecognition` (Chromium-family). If
  Chromium's speech service is unreachable (offline or region-blocked network —
  it fails with endless `network` errors), the engine automatically falls back
  to **server-side transcription**: the mic is recorded locally with a
  silence-detecting VAD and each utterance is transcribed by Groq Whisper via
  `POST /api/stt` (uses a `GROQ_API_KEY`; optional `STT_MODEL`
  override).
- **Voice output** — **ElevenLabs** via `/api/tts`, with the browser's own
  `speechSynthesis` as an automatic fallback.
- **Arc reactor / spectrum** — a real `AnalyserNode` fed by the live microphone
  (while listening) and by the played TTS audio (while speaking). No synthetic
  frequency data.
- **System power & compute** — Battery API, `navigator.hardwareConcurrency`,
  `navigator.deviceMemory`, and `performance.memory` (JS heap).
- **Network & environment** — Network Information API, real round-trip latency
  to the proxy, and Geolocation (permission-gated).
- **System diagnostics** — a real check runner reporting genuine results.
- **Directives** — persisted in `localStorage`.

## Security

API keys live **only on the server**. `vite.config.js` refuses to start if a
secret-like variable is exposed to the client (i.e. a `VITE_`-prefixed secret),
so no key can ever be bundled into the browser.

Agent capabilities are gated by the **policy kernel** (`server/security/`):
the model can *request* an action, but only the kernel *authorises* it. Every
capability is a **skill file** (`server/skills/`) that declares its own risk,
permissions and policy hints — the registry generates the permission table, so
ungated capabilities cannot exist. Filesystem access is limited to
Desktop/Documents with symlink, traversal, UNC, ADS, `.env*`, and sensitive-location
rejection; only vetted applications can be launched; `run_command` executes with
`shell: false` and a strict verb/flag policy; the web agent blocks SSRF,
cloud metadata, FRIDAY's own UI ports, and sensitive auth/banking hosts; every
decision is appended to `data/audit.jsonl`; and `/api/*` enforces same-origin
loopback host checks plus an HttpOnly `SameSite=Strict` `friday_sid` session
cookie. See [`SECURITY.md`](./SECURITY.md) for the full security architecture
and run `npm test` for the security regression suite.

## Platform notes

- **Windows 10/11** — full feature set, including native Windows UI Automation
  (`control_desktop_app`), volume/media controls, desktop app launching,
  clipboard, `zip_folder`, `convert_image`, and Windows WinRT toast notifications.
- **macOS / Linux** — AI chat, streaming agent loop, memory, hybrid RAG
  knowledge base, Puppeteer web agent, filesystem & developer skills, MCP
  servers, live host telemetry, cross-platform desktop app launch (`open -a` /
  `xdg-open`), native notifications (`osascript` / `notify-send`), clipboard
  (`pbcopy`/`pbpaste` / `wl-copy`/`xclip`), volume/media controls, `zip_folder`,
  and `convert_image` (`sips` / ImageMagick / `ffmpeg`) all run natively;
  Windows-only UIA automation returns a clear unsupported message.
  messages rather than crashing.

## Setup

```bash
npm install
```

Copy `.env.example` to `.env` and configure at least one provider:

```env
AI_PROVIDER=openrouter
OPENROUTER_API_KEY=your_openrouter_api_key_here
OPENROUTER_MODEL=nvidia/nemotron-3-ultra-550b-a55b:free

# Optional ElevenLabs voice (else the browser voice is used)
ELEVENLABS_API_KEY=your_elevenlabs_api_key_here
ELEVENLABS_VOICE_ID=your_elevenlabs_voice_id_here

# Optional: voice STT uses a Groq key (OpenRouter has no STT), and Groq is the
# automatic fallback for vision. Vision's primary is OpenRouter, reusing
# OPENROUTER_API_KEY — see Vision below.
# GROQ_API_KEY=your_groq_api_key_here

# Or run fully local with Ollama instead of the cloud link
# AI_PROVIDER=ollama
# OLLAMA_BASE_URL=http://localhost:11434
```

Then start it:

```bash
npm run dev
```

Open **http://127.0.0.1:5173/** (Chrome or Edge recommended).

### Build

```bash
npm run build
npm run preview
```

## Browser support

- **Chrome / Edge** — full feature set (speech recognition, `performance.memory`,
  Battery API, Network Information API).
- **Firefox / Safari** — typed commands and browser TTS work; unsupported
  metrics render as `N/A`.

## Server endpoints

| Route | Method | Purpose |
|---|---|---|
| `/api/auth/session` | POST | Issues the `HttpOnly`, `SameSite=Strict` `friday_sid` session cookie |
| `/api/health` | GET | Provider status; also used to measure link latency |
| `/api/agent` | POST | Agentic turn: model reasoning + kernel-gated tool execution (SSE stream) |
| `/api/chat` | POST | Plain chat completion (OpenRouter / Groq / Ollama) |
| `/api/tts` | POST | ElevenLabs speech audio (`audio/mpeg`) |
| `/api/stt` | POST | Server-side Groq Whisper speech transcription |
| `/api/memory` | GET | Long-term memory snapshot for the HUD card |
| `/api/tasks` | GET | Pending reminders/tasks for the HUD schedule card |
| `/api/notifications` | GET | Proactive alerts newer than `?since=<id>` (no `since` = seed only) |
| `/api/knowledge/stats` | GET | Indexed knowledge base file/chunk count and status |
| `/api/knowledge/index` | POST | Kernel-gated folder indexing into the local vector store |
| `/api/knowledge/search` | POST | Kernel-gated hybrid semantic + lexical knowledge search |

## Project layout

```
index.html              Stark HUD markup
style.css               HUD styling & animations
app.js                  Core controller (agent client, voice, screen share)
ui-manager.js           Chat / voice-status / confirmation rendering
sound-fx.js             Web Audio SFX synthesizer
SECURITY.md             Security architecture and threat model
vite-plugin-ai.js       Same-origin AI/TTS/STT proxy (keys never reach the client)
vite-plugin-agent.js    /api/agent, memory, tasks, notifications & knowledge routes
js/ai-client.js         Browser client (session auth, SSE streaming, retries)
js/voice.js             Always-on wake word engine (Web Speech / server STT + TTS + barge-in)
js/screen.js            Screen-share frame capture for vision
js/visualizer.js        Arc reactor + spectrum canvas
js/telemetry.js         Real browser metrics
js/diagnostics.js       Real full-diagnostic runner
js/directives.js        Task log (localStorage persistence)
server/middleware/      Localhost host/origin guard & session-cookie auth
server/skills/          35 self-contained skills + plugin registry
server/agent/           ReAct loop, confirmation pause/resume, system prompt
server/security/        Policy kernel, path/network/app/command policies, audit trail
server/memory/          Persistent long-term memory (facts + episodes)
server/web-agent/       Puppeteer browser automation engine
server/desktop-agent/   Windows UI Automation & window capture PowerShell bridge
server/lib/             Providers, HTTP utils, safe-fetch, embeddings, vector store,
                        app launcher, docx writer, paths, scheduler, notifier
test/                   Security, agent, web-agent, skill & lib regression tests (npm test)
```