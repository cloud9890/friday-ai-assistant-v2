/* ==========================================================================
   F.R.I.D.A.Y. // CORE APPLICATION CONTROLLER
   Real wiring only:
     - Agent loop via same-origin /api/agent (SSE streaming + Markdown)
     - Voice in/out via VoiceEngine (wake-word, Mic Mute, Ctrl+Space PTT,
       sentence-chunked streaming TTS)
     - Host OS telemetry, persisted audit log, multi-session chat + export,
       multimodal attachments, inline Memory/Schedule/Knowledge/Routine CRUD,
       and Control Center (Settings, MCP servers, Soft-Trash).
   ========================================================================== */

import { soundFX } from './sound-fx.js';
import { UIManager } from './ui-manager.js';
import { VoiceEngine } from './js/voice.js';
import {
  runAgent,
  checkHealth,
  apiFetch,
  fetchTelemetry,
  fetchAudit,
  fetchSessions,
  createSessionApi,
  fetchSessionApi,
  deleteSessionApi,
  exportSessionUrl,
  fetchRoutinesApi,
  saveRoutineApi,
  deleteRoutineApi,
  addMemoryFactApi,
  updateMemoryFactApi,
  deleteMemoryFactApi,
  cancelTaskApi,
  snoozeTaskApi,
  fetchTaskHistoryApi,
  indexKnowledgeAsyncApi,
  watchKnowledgeApi,
  unwatchKnowledgeApi,
  removeKnowledgeApi,
  fetchJobsApi,
  cancelJobApi,
  fetchSettingsApi,
  saveSettingsApi,
  fetchMcpServersApi,
  addMcpServerApi,
  removeMcpServerApi,
  connectMcpServerApi,
  disconnectMcpServerApi,
  fetchTrashApi,
  restoreTrashApi,
  emptyTrashApi
} from './js/ai-client.js';
import { HologramVisualizer } from './js/visualizer.js';
import { TelemetryMonitor } from './js/telemetry.js';
import { DirectiveManager } from './js/directives.js';
import { DiagnosticsManager } from './js/diagnostics.js';
import { ScreenShareManager } from './js/screen.js';

const MAX_CONTEXT_MESSAGES = 16;
const STOP_WORDS = ['stop', 'quiet', 'cancel', 'shut up', 'pause'];
const MAX_ATTACHMENTS = 5;
const MAX_TEXT_FILE_BYTES = 200_000;
const MAX_IMAGE_BYTES = 3_500_000;

function stripWakeWord(text) {
  return String(text || '').toLowerCase().replace(/^(friday|hey friday|ok friday|hi friday)[,\s]*/i, '').trim();
}

function formatUptime(sec) {
  const s = Number(sec) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

class FridayApp {
  constructor() {
    this.voiceEngine = new VoiceEngine();
    this.uiManager = new UIManager();
    this.screenShare = new ScreenShareManager();

    this.directives = [];
    this.conversation = [];
    this.currentSessionId = null;
    this.sessions = [];
    this.pendingAttachments = [];
    this.activityLog = [];
    this.auditFilter = '';
    this.scheduleTab = 'pending';
    this.activeKnowledgeJobId = null;
    this.watchedKnowledgePaths = [];

    this.currentTaskController = null;
    this.lastLinkHealth = null;
    this.linkDegraded = false;
    this.baseLinkState = null;
    this.tickerEvents = [];
    this.lastNotifyId = null;

    // Sentence-chunked streaming TTS cursor
    this._streamBuffer = '';
    this._spokenOffset = 0;

    this.initDOM();

    this.visualizer = new HologramVisualizer(this.voiceEngine);
    this.telemetryMonitor = new TelemetryMonitor(this);
    this.directiveManager = new DirectiveManager(this);
    this.diagnosticsManager = new DiagnosticsManager(this);

    this.visualizer.start();
    this.initEventListeners();
    this.initVoiceCallbacks();
    this.startClockTicker();
    this.telemetryMonitor.start();
    this.directiveManager.loadPersistentData();
    this.requestLocation();
    this.bootstrap();

    // Periodic live HUD refreshes
    this.refreshHostTelemetry();
    setInterval(() => this.refreshHostTelemetry(), 5000);
    this.refreshAuditLog();
    setInterval(() => this.refreshAuditLog(), 15000);
    this.refreshMemoryCore();
    setInterval(() => this.refreshMemoryCore(), 20000);
    this.refreshTasks();
    setInterval(() => this.refreshTasks(), 15000);
    this.refreshKnowledge();
    setInterval(() => this.refreshKnowledge(), 25000);
    this.refreshRoutines();
    setInterval(() => this.pollBackgroundJobs(), 2000);
    this.pollNotifications();
    setInterval(() => this.pollNotifications(), 5000);

    // Always-on wake word on page load (can be muted anytime with #btnToggleMic)
    this.voiceEngine.startAmbientListening();
    document.addEventListener('click', () => this.voiceEngine.resumeAudio(), { once: true });

    soundFX.playPowerUp();
  }

  /* ------------------------------------------------------------------------
     DOM INITIALIZATION
     ------------------------------------------------------------------------ */
  initDOM() {
    this.statusBadge = document.getElementById('statusBadge');
    this.statusText = document.getElementById('statusText');
    this.clockDisplay = document.getElementById('clockDisplay');
    this.footerStatus = document.getElementById('footerStatus');
    this.tickerText = document.getElementById('tickerText');

    // Header controls
    this.btnToggleMic = document.getElementById('btnToggleMic');
    this.btnPtt = document.getElementById('btnPtt');
    this.btnToggleSound = document.getElementById('btnToggleSound');
    this.btnToggleVoice = document.getElementById('btnToggleVoice');
    this.btnToggleScreen = document.getElementById('btnToggleScreen');
    this.btnOpenSettings = document.getElementById('btnOpenSettings');

    this.voiceBannerText = document.getElementById('voiceBannerText');
    this.voicePulsar = document.getElementById('voicePulsar');

    // Terminal + session + attachments + controls
    this.terminalCard = document.getElementById('terminalCard');
    this.chatStream = document.getElementById('chatStream');
    this.cmdInput = document.getElementById('cmdInput');
    this.btnSend = document.getElementById('btnSend');
    this.btnStopTask = document.getElementById('btnStopTask');
    this.btnAttachFile = document.getElementById('btnAttachFile');
    this.fileAttachInput = document.getElementById('fileAttachInput');
    this.attachmentStrip = document.getElementById('attachmentStrip');

    this.sessionSelect = document.getElementById('sessionSelect');
    this.btnNewSession = document.getElementById('btnNewSession');
    this.btnExportSession = document.getElementById('btnExportSession');
    this.btnDeleteSession = document.getElementById('btnDeleteSession');

    // Host telemetry & power
    this.hostPlatformTag = document.getElementById('hostPlatformTag');
    this.hostCpuVal = document.getElementById('hostCpuVal');
    this.hostCpuBar = document.getElementById('hostCpuBar');
    this.hostRamVal = document.getElementById('hostRamVal');
    this.hostRamBar = document.getElementById('hostRamBar');
    this.hostDiskVal = document.getElementById('hostDiskVal');
    this.hostDiskBar = document.getElementById('hostDiskBar');
    this.batteryVal = document.getElementById('batteryVal');
    this.batteryBar = document.getElementById('batteryBar');
    this.chargeStateVal = document.getElementById('chargeStateVal');
    this.deviceMemVal = document.getElementById('deviceMemVal');
    this.coresVal = document.getElementById('coresVal');

    // Network & environment
    this.scanLoc = document.getElementById('scanLoc');
    this.scanNetType = document.getElementById('scanNetType');
    this.scanDownlink = document.getElementById('scanDownlink');
    this.scanRtt = document.getElementById('scanRtt');

    // System diagnostics
    this.heapVal = document.getElementById('heapVal');
    this.heapBar = document.getElementById('heapBar');
    this.pingVal = document.getElementById('pingVal');
    this.pingBar = document.getElementById('pingBar');
    this.linkVal = document.getElementById('linkVal');

    // Directives
    this.directiveInput = document.getElementById('directiveInput');
    this.btnAddDirective = document.getElementById('btnAddDirective');
    this.directiveList = document.getElementById('directiveList');
    this.directiveCount = document.getElementById('directiveCount');

    // Protocols & routines
    this.btnDailyBriefing = document.getElementById('btnDailyBriefing');
    this.btnRunDiagnostics = document.getElementById('btnRunDiagnostics');
    this.btnAddRoutine = document.getElementById('btnAddRoutine');
    this.routineList = document.getElementById('routineList');

    // Audit & activity log
    this.activityList = document.getElementById('activityList');
    this.auditFilterBar = document.getElementById('auditFilterBar');

    // Memory core
    this.memoryCount = document.getElementById('memoryCount');
    this.memoryList = document.getElementById('memoryList');
    this.memoryKeyInput = document.getElementById('memoryKeyInput');
    this.memoryValInput = document.getElementById('memoryValInput');
    this.btnAddMemory = document.getElementById('btnAddMemory');

    // Knowledge base
    this.knowledgeCount = document.getElementById('knowledgeCount');
    this.knowledgeList = document.getElementById('knowledgeList');
    this.knowledgePathInput = document.getElementById('knowledgePathInput');
    this.btnIndexKnowledge = document.getElementById('btnIndexKnowledge');
    this.btnWatchKnowledge = document.getElementById('btnWatchKnowledge');
    this.chkVisionOcr = document.getElementById('chkVisionOcr');
    this.knowledgeJobBar = document.getElementById('knowledgeJobBar');
    this.knowledgeJobLabel = document.getElementById('knowledgeJobLabel');
    this.knowledgeJobFill = document.getElementById('knowledgeJobFill');
    this.btnCancelKnowledgeJob = document.getElementById('btnCancelKnowledgeJob');

    // Schedule
    this.scheduleTabBar = document.getElementById('scheduleTabBar');
    this.taskCount = document.getElementById('taskCount');
    this.taskList = document.getElementById('taskList');

    // Notifications & diagnostic overlay
    this.notifyToasts = document.getElementById('notifyToasts');
    this.protocolOverlay = document.getElementById('protocolOverlay');
    this.protocolOverlayIcon = document.getElementById('protocolOverlayIcon');
    this.protocolOverlayTitle = document.getElementById('protocolOverlayTitle');
    this.protocolOverlayDesc = document.getElementById('protocolOverlayDesc');
    this.btnDismissProtocol = document.getElementById('btnDismissProtocol');

    // Control Center drawer
    this.settingsOverlay = document.getElementById('settingsOverlay');
    this.btnCloseSettings = document.getElementById('btnCloseSettings');
    this.settingsTabs = document.getElementById('settingsTabs');
    this.setProvider = document.getElementById('setProvider');
    this.setOpenRouterModel = document.getElementById('setOpenRouterModel');
    this.setGroqModel = document.getElementById('setGroqModel');
    this.setOllamaUrl = document.getElementById('setOllamaUrl');
    this.setOllamaModel = document.getElementById('setOllamaModel');
    this.setVoiceId = document.getElementById('setVoiceId');
    this.btnSaveSettings = document.getElementById('btnSaveSettings');
    this.settingsSaveMsg = document.getElementById('settingsSaveMsg');

    this.mcpServerList = document.getElementById('mcpServerList');
    this.mcpName = document.getElementById('mcpName');
    this.mcpCommand = document.getElementById('mcpCommand');
    this.mcpArgs = document.getElementById('mcpArgs');
    this.mcpReadOnly = document.getElementById('mcpReadOnly');
    this.btnAddMcpServer = document.getElementById('btnAddMcpServer');
    this.mcpMsg = document.getElementById('mcpMsg');

    this.trashList = document.getElementById('trashList');
    this.btnEmptyTrash = document.getElementById('btnEmptyTrash');
  }

  /* ------------------------------------------------------------------------
     EVENT LISTENERS & BINDINGS
     ------------------------------------------------------------------------ */
  initEventListeners() {
    this.btnSend.addEventListener('click', () => this.handleUserCommand());
    this.cmdInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this.handleUserCommand();
      }
    });

    // Visible Stop button
    this.btnStopTask?.addEventListener('click', () => this.stopActiveTask());

    // Quick command chips
    document.querySelectorAll('.quick-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        this.cmdInput.value = chip.getAttribute('data-cmd') || '';
        this.handleUserCommand();
      });
    });

    // Mic Mute toggle
    this.btnToggleMic?.addEventListener('click', async () => {
      soundFX.playClick();
      const muted = await this.voiceEngine.toggleMicMute();
      this.btnToggleMic.classList.toggle('active', !muted);
      this.btnToggleMic.classList.toggle('muted', muted);
      this.logEvent(muted ? 'Microphone muted' : 'Microphone active');
    });

    // Push-to-Talk button (hold mouse/touch)
    if (this.btnPtt) {
      const startPtt = (e) => {
        e.preventDefault();
        this.btnPtt.classList.add('active');
        this.voiceEngine.startPushToTalk();
      };
      const endPtt = () => {
        this.btnPtt.classList.remove('active');
        this.voiceEngine.stopPushToTalk();
      };
      this.btnPtt.addEventListener('mousedown', startPtt);
      this.btnPtt.addEventListener('mouseup', endPtt);
      this.btnPtt.addEventListener('mouseleave', () => { if (this.voiceEngine.pttActive) endPtt(); });
      this.btnPtt.addEventListener('touchstart', startPtt, { passive: false });
      this.btnPtt.addEventListener('touchend', endPtt);
    }

    // Keyboard shortcuts: Ctrl+Space Push-to-Talk, Escape to stop/dismiss
    window.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        this.btnPtt?.classList.add('active');
        this.voiceEngine.startPushToTalk();
      } else if (e.key === 'Escape') {
        if (this.settingsOverlay?.classList.contains('active')) {
          this.settingsOverlay.classList.remove('active');
        } else if (this.protocolOverlay?.classList.contains('active')) {
          this.protocolOverlay.classList.remove('active');
        } else if (this.currentTaskController || this.voiceEngine.isSpeaking) {
          this.stopActiveTask();
        }
      }
    });
    window.addEventListener('keyup', (e) => {
      if ((e.code === 'Space' || e.key === 'Control') && this.voiceEngine.pttActive) {
        this.btnPtt?.classList.remove('active');
        this.voiceEngine.stopPushToTalk();
      }
    });

    // Sound FX, Voice Output & Screen Share toggles
    this.btnToggleSound.addEventListener('click', () => {
      soundFX.enabled = !soundFX.enabled;
      this.btnToggleSound.classList.toggle('active', soundFX.enabled);
      if (soundFX.enabled) soundFX.playClick();
    });

    this.btnToggleVoice.addEventListener('click', () => {
      this.voiceEngine.voiceOutputEnabled = !this.voiceEngine.voiceOutputEnabled;
      this.btnToggleVoice.classList.toggle('active', this.voiceEngine.voiceOutputEnabled);
      if (!this.voiceEngine.voiceOutputEnabled) this.voiceEngine.stopSpeaking();
      soundFX.playClick();
    });

    this.screenShare.onStop = () => {
      this.btnToggleScreen?.classList.remove('active');
      this.logEvent('Screen sharing OFF');
    };
    this.btnToggleScreen.addEventListener('click', async () => {
      soundFX.playClick();
      try {
        const enabled = await this.screenShare.toggle();
        this.btnToggleScreen.classList.toggle('active', enabled);
        if (enabled) this.logEvent('Screen sharing ON');
      } catch (err) {
        this.logEvent('Screen sharing refused');
        this.uiManager.appendChatMessage('friday', `I could not start screen sharing, Boss: ${err.message}`);
      }
    });

    // Multimodal Attachments: file picker, paste screenshot, drag & drop
    this.btnAttachFile?.addEventListener('click', () => this.fileAttachInput?.click());
    this.fileAttachInput?.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      for (const f of files) await this.addAttachmentFile(f);
      e.target.value = '';
    });
    this.cmdInput?.addEventListener('paste', async (e) => {
      const items = Array.from(e.clipboardData?.items || []);
      for (const item of items) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            await this.addAttachmentFile(f);
          }
        }
      }
    });
    if (this.terminalCard) {
      this.terminalCard.addEventListener('dragover', (e) => {
        e.preventDefault();
        this.terminalCard.classList.add('drag-over');
      });
      this.terminalCard.addEventListener('dragleave', () => {
        this.terminalCard.classList.remove('drag-over');
      });
      this.terminalCard.addEventListener('drop', async (e) => {
        e.preventDefault();
        this.terminalCard.classList.remove('drag-over');
        const files = Array.from(e.dataTransfer?.files || []);
        for (const f of files) await this.addAttachmentFile(f);
      });
    }

    // Sessions toolbar
    this.sessionSelect?.addEventListener('change', () => this.switchSession(this.sessionSelect.value));
    this.btnNewSession?.addEventListener('click', () => this.startNewSession());
    this.btnExportSession?.addEventListener('click', () => {
      if (!this.currentSessionId) return;
      soundFX.playClick();
      window.open(exportSessionUrl(this.currentSessionId), '_blank', 'noopener');
    });
    this.btnDeleteSession?.addEventListener('click', () => this.deleteCurrentSession());

    // Directives
    this.btnAddDirective.addEventListener('click', () => this.directiveManager.addDirectiveFromInput());
    this.directiveInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.directiveManager.addDirectiveFromInput();
    });

    // Protocols & Routines
    this.btnDailyBriefing?.addEventListener('click', () => {
      this.cmdInput.value = 'Friday, give me my daily briefing';
      this.handleUserCommand();
    });
    this.btnRunDiagnostics.addEventListener('click', () => this.diagnosticsManager.run());
    this.btnAddRoutine?.addEventListener('click', () => this.promptCreateRoutine());

    // Memory quick-add
    this.btnAddMemory?.addEventListener('click', () => this.handleAddMemory());
    this.memoryValInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.handleAddMemory();
    });

    // Knowledge controls
    this.btnIndexKnowledge?.addEventListener('click', () => this.indexKnowledge());
    this.btnWatchKnowledge?.addEventListener('click', () => this.toggleWatchKnowledge());
    this.btnCancelKnowledgeJob?.addEventListener('click', () => this.cancelActiveKnowledgeJob());

    // Schedule tabs (Pending / History)
    this.scheduleTabBar?.querySelectorAll('[data-sched-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.scheduleTab = btn.getAttribute('data-sched-tab') || 'pending';
        this.scheduleTabBar.querySelectorAll('[data-sched-tab]').forEach(b => b.classList.toggle('active', b === btn));
        this.refreshTasks();
      });
    });

    // Audit filter bar
    this.auditFilterBar?.querySelectorAll('[data-audit-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.auditFilter = btn.getAttribute('data-audit-filter') || '';
        this.auditFilterBar.querySelectorAll('[data-audit-filter]').forEach(b => b.classList.toggle('active', b === btn));
        this.refreshAuditLog();
      });
    });

    // Diagnostic overlay dismiss
    this.btnDismissProtocol.addEventListener('click', () => {
      soundFX.playClick();
      this.protocolOverlay.classList.remove('active');
    });

    // Control Center drawer (Settings / MCP / Soft-Trash)
    this.btnOpenSettings?.addEventListener('click', () => this.openControlCenter());
    this.btnCloseSettings?.addEventListener('click', () => this.settingsOverlay?.classList.remove('active'));
    this.settingsOverlay?.addEventListener('click', (e) => {
      if (e.target === this.settingsOverlay) this.settingsOverlay.classList.remove('active');
    });
    this.settingsTabs?.querySelectorAll('.settings-tab').forEach((tab) => {
      tab.addEventListener('click', () => this.switchControlTab(tab.getAttribute('data-tab')));
    });
    this.btnSaveSettings?.addEventListener('click', () => this.handleSaveSettings());
    this.btnAddMcpServer?.addEventListener('click', () => this.handleAddMcpServer());
    this.btnEmptyTrash?.addEventListener('click', () => this.handleEmptyTrash());
  }

  /* ------------------------------------------------------------------------
     VOICE CALLBACKS
     ------------------------------------------------------------------------ */
  initVoiceCallbacks() {
    this.voiceEngine.onStatusChangeCallback = (status) => {
      this.uiManager.updateVoiceUIStatus(status);
      this.updateStopButtonVisibility();
    };
    this.voiceEngine.onTranscriptCallback = (transcript) => {
      this.cmdInput.value = transcript;
      this.handleUserCommand(transcript);
    };
  }

  updateStopButtonVisibility() {
    if (!this.btnStopTask) return;
    const active = Boolean(this.currentTaskController || this.voiceEngine.isSpeaking);
    this.btnStopTask.hidden = !active;
  }

  stopActiveTask() {
    soundFX.playClick();
    if (this.currentTaskController) {
      this.currentTaskController.abort();
      this.currentTaskController = null;
    }
    this.voiceEngine.stopSpeaking();
    this._streamBuffer = '';
    this._spokenOffset = 0;
    this.updateStopButtonVisibility();
    this.uiManager.appendActionNote('STOPPED — Standing by, Boss.');
    this.logEvent('Stopped by Boss');
  }

  /* ------------------------------------------------------------------------
     BOOTSTRAP & SESSIONS
     ------------------------------------------------------------------------ */
  async bootstrap() {
    this.logEvent('Interface initialised');
    const health = await checkHealth();
    this.handleLinkHealth(health);

    await this.loadSessions();

    if (this.conversation.length === 0) {
      if (health.ok && health.configured) {
        this.uiManager.appendChatMessage('friday', 'All systems online and standing by, Boss.');
        this.logEvent('Systems online');
      } else if (health.ok && !health.configured) {
        const fallbackNote = health.fallbackConfigured
          ? 'Running on my local backup model for now, Boss.'
          : "I'm running without my AI core, Boss. Set OPENROUTER_API_KEY in .env or start Ollama to bring me fully online.";
        this.uiManager.appendChatMessage('friday', fallbackNote);
        this.logEvent('Cloud link not configured');
      } else {
        this.uiManager.appendChatMessage('friday', "I can't reach my core systems right now, Boss. Standing by.");
        this.logEvent('Neural link unreachable');
      }
    }
  }

  async loadSessions() {
    try {
      const data = await fetchSessions();
      this.sessions = Array.isArray(data.sessions) ? data.sessions : [];
      if (this.sessions.length === 0) {
        const created = await createSessionApi('New Session');
        if (created.session) this.sessions = [created.session];
      }
      this.renderSessionDropdown();
      const targetId = this.currentSessionId && this.sessions.some(s => s.id === this.currentSessionId)
        ? this.currentSessionId
        : this.sessions[0]?.id;
      if (targetId) await this.switchSession(targetId, { silent: true });
    } catch (e) {
      console.warn('Sessions load failed:', e && e.message);
    }
  }

  renderSessionDropdown() {
    if (!this.sessionSelect) return;
    this.sessionSelect.textContent = '';
    for (const s of this.sessions) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.title || 'New Session';
      if (s.id === this.currentSessionId) opt.selected = true;
      this.sessionSelect.appendChild(opt);
    }
  }

  async switchSession(id, { silent = false } = {}) {
    if (!id) return;
    try {
      const data = await fetchSessionApi(id);
      if (!data.session) return;
      this.currentSessionId = data.session.id;
      if (this.sessionSelect) this.sessionSelect.value = this.currentSessionId;
      this.uiManager.clearChatStream();
      this.conversation = [];
      for (const m of data.session.messages || []) {
        const author = m.role === 'user' ? 'user' : 'friday';
        this.uiManager.appendChatMessage(author, m.content, { timestamp: m.ts });
        this.conversation.push({ role: m.role, content: m.content });
      }
      this.conversation = this.conversation.slice(-MAX_CONTEXT_MESSAGES);
      if (!silent) {
        soundFX.playClick();
        this.logEvent(`Session: ${data.session.title}`);
      }
    } catch (e) {
      console.warn('Switch session failed:', e && e.message);
    }
  }

  async startNewSession() {
    soundFX.playClick();
    try {
      const data = await createSessionApi('New Session');
      if (data.session) {
        this.sessions.unshift(data.session);
        this.currentSessionId = data.session.id;
        this.renderSessionDropdown();
        this.uiManager.clearChatStream();
        this.conversation = [];
        this.uiManager.appendChatMessage('friday', 'Fresh session ready, Boss.');
        this.logEvent('New session created');
      }
    } catch (e) {
      console.warn('Create session failed:', e && e.message);
    }
  }

  async deleteCurrentSession() {
    if (!this.currentSessionId) return;
    soundFX.playClick();
    try {
      await deleteSessionApi(this.currentSessionId);
      this.currentSessionId = null;
      await this.loadSessions();
      this.logEvent('Session deleted');
    } catch (e) {
      console.warn('Delete session failed:', e && e.message);
    }
  }

  /* ------------------------------------------------------------------------
     MULTIMODAL ATTACHMENTS (paste screenshot / drag & drop / file picker)
     ------------------------------------------------------------------------ */
  async addAttachmentFile(file) {
    if (!file || this.pendingAttachments.length >= MAX_ATTACHMENTS) return;
    if (file.type && file.type.startsWith('image/')) {
      if (file.size > MAX_IMAGE_BYTES) {
        this.uiManager.appendActionNote(`ATTACHMENT SKIPPED — ${file.name} exceeds 3.5 MB.`);
        return;
      }
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      this.pendingAttachments.push({ kind: 'image', name: file.name || 'pasted-image.png', dataUrl });
    } else {
      if (file.size > MAX_TEXT_FILE_BYTES) {
        this.uiManager.appendActionNote(`ATTACHMENT SKIPPED — ${file.name} exceeds 200 KB text limit.`);
        return;
      }
      const text = await file.text();
      this.pendingAttachments.push({ kind: 'text', name: file.name || 'file.txt', text });
    }
    this.renderAttachmentStrip();
    soundFX.playClick();
  }

  renderAttachmentStrip() {
    if (!this.attachmentStrip) return;
    this.attachmentStrip.textContent = '';
    if (this.pendingAttachments.length === 0) {
      this.attachmentStrip.hidden = true;
      return;
    }
    this.attachmentStrip.hidden = false;
    this.pendingAttachments.forEach((att, idx) => {
      const chip = document.createElement('span');
      chip.className = 'attachment-chip';
      const lbl = document.createElement('span');
      lbl.textContent = `${att.kind === 'image' ? 'IMG' : 'FILE'} · ${att.name}`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        this.pendingAttachments.splice(idx, 1);
        this.renderAttachmentStrip();
      });
      chip.appendChild(lbl);
      chip.appendChild(rm);
      this.attachmentStrip.appendChild(chip);
    });
  }

  /* ------------------------------------------------------------------------
     HOST TELEMETRY & LINK HEALTH
     ------------------------------------------------------------------------ */
  async refreshHostTelemetry() {
    try {
      const data = await fetchTelemetry();
      if (this.hostPlatformTag) {
        this.hostPlatformTag.textContent = `${String(data.platform || 'HOST').toUpperCase()} · ${formatUptime(data.uptimeSec)}`;
      }
      if (this.hostCpuVal && data.cpu) {
        const pct = data.cpu.percent;
        this.hostCpuVal.textContent = pct === null ? `${data.cpu.cores} CORES` : `${pct}% (${data.cpu.cores}c)`;
        if (this.hostCpuBar) this.hostCpuBar.style.width = `${pct ?? 0}%`;
      }
      if (this.hostRamVal && data.memory) {
        this.hostRamVal.textContent = `${data.memory.usedGB}/${data.memory.totalGB} GB (${data.memory.percent}%)`;
        if (this.hostRamBar) this.hostRamBar.style.width = `${data.memory.percent}%`;
      }
      if (this.hostDiskVal && data.disk) {
        this.hostDiskVal.textContent = data.disk.percent !== null
          ? `${data.disk.usedGB}/${data.disk.totalGB} GB (${data.disk.percent}%)`
          : 'N/A';
        if (this.hostDiskBar) this.hostDiskBar.style.width = `${data.disk.percent ?? 0}%`;
      }
    } catch { /* optional surface */ }
  }

  handleLinkHealth(health) {
    this.lastLinkHealth = health;
    if (this.footerStatus) this.footerStatus.textContent = `STATUS: ${health.ok ? '200 OK' : 'LINK DOWN'}`;

    let label = 'F.R.I.D.A.Y. OFFLINE';
    let cls = 'status-offline';
    if (health.ok && health.configured) {
      const isCloud = health.provider !== 'ollama';
      label = isCloud ? 'F.R.I.D.A.Y. CLOUD LINK' : 'F.R.I.D.A.Y. LOCAL MODEL';
      cls = isCloud ? 'status-online' : 'status-local';
    } else if (health.ok && !health.configured && health.fallbackConfigured) {
      label = 'F.R.I.D.A.Y. LOCAL MODEL';
      cls = 'status-local';
    }

    this.baseLinkState = { label, cls };
    if (!this.linkDegraded) this.applyLinkState(label, cls);
  }

  applyLinkState(label, cls) {
    if (!this.statusBadge || !this.statusText) return;
    this.statusText.textContent = label;
    this.statusBadge.className = `hud-badge ${cls}`;
  }

  markDegraded() {
    this.linkDegraded = true;
    this.applyLinkState('F.R.I.D.A.Y. DEGRADED', 'status-local');
  }

  markHealthy() {
    if (!this.linkDegraded) return;
    this.linkDegraded = false;
    if (this.baseLinkState) this.applyLinkState(this.baseLinkState.label, this.baseLinkState.cls);
  }

  requestLocation() {
    if (!this.scanLoc) return;
    if (!navigator.geolocation) { this.scanLoc.textContent = 'UNAVAILABLE'; return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        this.scanLoc.textContent = `${latitude.toFixed(3)}, ${longitude.toFixed(3)}`;
      },
      () => { this.scanLoc.textContent = 'WITHHELD'; },
      { timeout: 10000, maximumAge: 600000 }
    );
  }

  /* ------------------------------------------------------------------------
     TICKER + PERSISTED SECURITY AUDIT LOG
     ------------------------------------------------------------------------ */
  logEvent(message) {
    this.tickerEvents.push(message);
    if (this.tickerEvents.length > 6) this.tickerEvents.shift();
    if (this.tickerText) this.tickerText.textContent = this.tickerEvents.join('  //  ');
    this.activityLog.unshift({ time: new Date(), message });
    if (this.activityLog.length > 8) this.activityLog.pop();
  }

  async refreshAuditLog() {
    if (!this.activityList) return;
    try {
      const data = await fetchAudit({ limit: 14, decision: this.auditFilter });
      const entries = Array.isArray(data.entries) ? data.entries : [];
      this.activityList.textContent = '';

      if (entries.length === 0) {
        const li = document.createElement('li');
        li.className = 'activity-item empty';
        li.textContent = this.auditFilter ? `No ${this.auditFilter.toUpperCase()} audit entries.` : 'No audit events recorded yet.';
        this.activityList.appendChild(li);
        return;
      }

      for (const entry of entries) {
        const li = document.createElement('li');
        const dec = String(entry.decision || '').toLowerCase();
        li.className = `activity-item audit-${dec}`;

        const time = document.createElement('span');
        time.className = 'a-time';
        time.textContent = entry.ts
          ? new Date(entry.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          : '--:--';

        const badge = document.createElement('span');
        badge.className = `audit-badge ${dec}`;
        badge.textContent = (dec || 'LOG').toUpperCase();

        const msg = document.createElement('span');
        msg.className = 'a-msg';
        const target = entry.target ? ` (${String(entry.target).slice(0, 36)})` : '';
        msg.textContent = `${entry.tool || 'system'}${target}`;
        if (entry.reason) msg.title = entry.reason;

        li.appendChild(time);
        li.appendChild(badge);
        li.appendChild(msg);
        this.activityList.appendChild(li);
      }
    } catch { /* fallback quietly */ }
  }

  /* ------------------------------------------------------------------------
     PROTOCOLS & NAMED ROUTINES
     ------------------------------------------------------------------------ */
  async refreshRoutines() {
    if (!this.routineList) return;
    try {
      const data = await fetchRoutinesApi();
      const routines = Array.isArray(data.routines) ? data.routines : [];
      this.routineList.textContent = '';
      if (routines.length === 0) {
        const li = document.createElement('li');
        li.className = 'routine-item empty';
        li.textContent = 'No custom routines saved yet — click + ROUTINE or ask F.R.I.D.A.Y. to save one.';
        this.routineList.appendChild(li);
        return;
      }
      for (const r of routines) {
        const li = document.createElement('li');
        li.className = 'routine-item';

        const name = document.createElement('span');
        name.className = 'r-name';
        name.textContent = `${r.name} (${(r.steps || []).length})`;
        name.title = r.description || '';

        const actions = document.createElement('div');
        actions.className = 'inline-actions';

        const runBtn = document.createElement('button');
        runBtn.className = 'mini-hud-btn';
        runBtn.textContent = 'RUN';
        runBtn.addEventListener('click', () => {
          this.cmdInput.value = `Friday, run routine "${r.name}"`;
          this.handleUserCommand();
        });

        const delBtn = document.createElement('button');
        delBtn.className = 'mini-hud-btn danger';
        delBtn.textContent = '×';
        delBtn.addEventListener('click', async () => {
          soundFX.playClick();
          await deleteRoutineApi(r.id);
          this.refreshRoutines();
        });

        actions.appendChild(runBtn);
        actions.appendChild(delBtn);
        li.appendChild(name);
        li.appendChild(actions);
        this.routineList.appendChild(li);
      }
    } catch { /* optional surface */ }
  }

  async promptCreateRoutine() {
    const name = window.prompt('Routine name (e.g. Morning Dev):');
    if (!name || !name.trim()) return;
    const rawApps = window.prompt('Steps to open (comma-separated apps or URLs, e.g. vscode, https://github.com):');
    if (!rawApps || !rawApps.trim()) return;
    const steps = rawApps.split(',').map(s => s.trim()).filter(Boolean).map(item => {
      if (/^https?:\/\//i.test(item)) return { type: 'url', target: item };
      return { type: 'app', target: item };
    });
    if (!steps.length) return;
    try {
      await saveRoutineApi({ name: name.trim(), steps });
      soundFX.playSuccess();
      this.logEvent(`Routine saved: ${name.trim()}`);
      this.refreshRoutines();
    } catch (e) {
      this.uiManager.appendChatMessage('friday', `Could not save routine: ${e.message}`);
    }
  }

  /* ------------------------------------------------------------------------
     MEMORY CORE (inline Add, Edit, Delete)
     ------------------------------------------------------------------------ */
  async handleAddMemory() {
    const key = (this.memoryKeyInput?.value || '').trim();
    const val = (this.memoryValInput?.value || '').trim();
    if (!key || !val) return;
    try {
      await addMemoryFactApi(key, val);
      this.memoryKeyInput.value = '';
      this.memoryValInput.value = '';
      soundFX.playSuccess();
      this.refreshMemoryCore();
    } catch (e) {
      this.uiManager.appendActionNote(`MEMORY ERROR — ${e.message}`);
    }
  }

  async refreshMemoryCore() {
    try {
      const res = await apiFetch('/api/memory');
      if (!res.ok) return;
      const data = await res.json();
      const facts = Array.isArray(data.facts) ? data.facts : [];
      const count = Number(data.factsCount) || 0;
      if (this.memoryCount) this.memoryCount.textContent = `${count} FACT${count === 1 ? '' : 'S'}`;
      if (!this.memoryList) return;
      this.memoryList.textContent = '';

      if (facts.length === 0) {
        const li = document.createElement('li');
        li.className = 'memory-item empty';
        li.textContent = 'No memories stored yet — add one above or tell me to remember something, Boss.';
        this.memoryList.appendChild(li);
        return;
      }

      for (const fact of facts.slice(0, 8)) {
        const li = document.createElement('li');
        li.className = 'memory-item';

        const textWrap = document.createElement('div');
        textWrap.className = 'm-text-wrap';
        const key = document.createElement('span');
        key.className = 'm-key';
        key.textContent = fact.key;
        const value = document.createElement('span');
        value.className = 'm-val';
        value.textContent = fact.value;
        textWrap.appendChild(key);
        textWrap.appendChild(value);

        const actions = document.createElement('div');
        actions.className = 'inline-actions';

        const editBtn = document.createElement('button');
        editBtn.className = 'mini-hud-btn';
        editBtn.textContent = '✎';
        editBtn.title = 'Edit fact';
        editBtn.addEventListener('click', async () => {
          const next = window.prompt(`Update "${fact.key}":`, fact.value);
          if (next === null || !next.trim()) return;
          await updateMemoryFactApi(fact.key, next.trim());
          soundFX.playClick();
          this.refreshMemoryCore();
        });

        const delBtn = document.createElement('button');
        delBtn.className = 'mini-hud-btn danger';
        delBtn.textContent = '×';
        delBtn.title = 'Delete fact';
        delBtn.addEventListener('click', async () => {
          await deleteMemoryFactApi(fact.key);
          soundFX.playClick();
          this.refreshMemoryCore();
        });

        actions.appendChild(editBtn);
        actions.appendChild(delBtn);
        li.appendChild(textWrap);
        li.appendChild(actions);
        this.memoryList.appendChild(li);
      }
    } catch { /* optional surface */ }
  }

  /* ------------------------------------------------------------------------
     KNOWLEDGE BASE (custom folder, async job progress, watch, remove)
     ------------------------------------------------------------------------ */
  async refreshKnowledge() {
    if (!this.knowledgeList) return;
    try {
      const res = await apiFetch('/api/knowledge/stats');
      if (!res.ok) return;
      const data = await res.json();
      this.watchedKnowledgePaths = Array.isArray(data.watched) ? data.watched : [];
      if (this.btnWatchKnowledge) {
        const watching = this.watchedKnowledgePaths.length > 0;
        this.btnWatchKnowledge.classList.toggle('active', watching);
        this.btnWatchKnowledge.textContent = watching ? `WATCHING (${this.watchedKnowledgePaths.length})` : 'WATCH';
      }
      if (this.knowledgeCount) {
        const n = data.sources || 0;
        this.knowledgeCount.textContent = `${n} SOURCE${n === 1 ? '' : 'S'}`;
      }
      this.knowledgeList.textContent = '';
      const rows = (data.top || []).slice(0, 5);
      if (rows.length === 0) {
        const li = document.createElement('li');
        li.className = 'kn-item empty';
        li.textContent = 'No documents indexed — choose a folder and click INDEX, Boss.';
        this.knowledgeList.appendChild(li);
        return;
      }
      for (const row of rows) {
        const li = document.createElement('li');
        li.className = 'kn-item';
        const name = document.createElement('span');
        name.className = 'kn-path';
        name.textContent = String(row.path || '').split(/[\\/]/).slice(-2).join('/');
        name.title = row.path || '';

        const right = document.createElement('div');
        right.className = 'inline-actions';
        const meta = document.createElement('span');
        meta.className = 'kn-meta';
        meta.textContent = `${row.chunks}c`;
        const rmBtn = document.createElement('button');
        rmBtn.className = 'mini-hud-btn danger';
        rmBtn.textContent = '×';
        rmBtn.title = 'Remove from index';
        rmBtn.addEventListener('click', async () => {
          soundFX.playClick();
          await removeKnowledgeApi(row.path);
          this.refreshKnowledge();
        });
        right.appendChild(meta);
        right.appendChild(rmBtn);
        li.appendChild(name);
        li.appendChild(right);
        this.knowledgeList.appendChild(li);
      }
      if (data.embedder) {
        const li = document.createElement('li');
        li.className = 'kn-item empty';
        li.textContent = `${data.chunks || 0} chunks · ${data.embedder}`;
        this.knowledgeList.appendChild(li);
      }
    } catch { /* optional surface */ }
  }

  async indexKnowledge() {
    const target = (this.knowledgePathInput?.value || 'documents').trim() || 'documents';
    const visionOcr = Boolean(this.chkVisionOcr?.checked);
    soundFX.playClick();
    this.logEvent(`Indexing ${target}…`);
    try {
      const data = await indexKnowledgeAsyncApi(target, visionOcr);
      this.activeKnowledgeJobId = data.job?.id || null;
      this.pollBackgroundJobs();
    } catch (e) {
      this.logEvent('Indexing denied/failed');
      this.uiManager.appendChatMessage('friday', `I could not index "${target}", Boss: ${e.message}`);
    }
  }

  async toggleWatchKnowledge() {
    const target = (this.knowledgePathInput?.value || 'documents').trim() || 'documents';
    soundFX.playClick();
    try {
      if (this.watchedKnowledgePaths.length > 0) {
        for (const p of this.watchedKnowledgePaths) await unwatchKnowledgeApi(p);
        this.logEvent('Folder watcher stopped');
      } else {
        await watchKnowledgeApi(target);
        this.logEvent(`Watching ${target}`);
      }
      await this.refreshKnowledge();
    } catch (e) {
      this.uiManager.appendChatMessage('friday', `Could not update folder watch: ${e.message}`);
    }
  }

  async cancelActiveKnowledgeJob() {
    if (!this.activeKnowledgeJobId) return;
    soundFX.playClick();
    try {
      await cancelJobApi(this.activeKnowledgeJobId);
      this.logEvent('Indexing cancelled');
    } catch { /* ignore */ }
  }

  async pollBackgroundJobs() {
    if (!this.knowledgeJobBar) return;
    try {
      const data = await fetchJobsApi();
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      const active = jobs.find(j => j.status === 'running' || j.status === 'queued');
      if (active) {
        this.activeKnowledgeJobId = active.id;
        this.knowledgeJobBar.hidden = false;
        const pct = typeof active.progress === 'number' ? active.progress : 15;
        if (this.knowledgeJobLabel) {
          this.knowledgeJobLabel.textContent = active.message || active.label;
        }
        if (this.knowledgeJobFill) this.knowledgeJobFill.style.width = `${pct}%`;
        return;
      }
      if (this.activeKnowledgeJobId) {
        const finished = jobs.find(j => j.id === this.activeKnowledgeJobId);
        this.activeKnowledgeJobId = null;
        this.knowledgeJobBar.hidden = true;
        if ((finished?.status === 'completed' || finished?.status === 'done') && finished.result) {
          const r = finished.result;
          this.logEvent(`Indexed ${r.indexed} file(s)`);
          this.refreshKnowledge();
        }
      } else {
        this.knowledgeJobBar.hidden = true;
      }
    } catch { /* optional */ }
  }

  /* ------------------------------------------------------------------------
     SCHEDULE (pending + recurrence + snooze/cancel + run history)
     ------------------------------------------------------------------------ */
  async refreshTasks() {
    if (!this.taskList) return;
    try {
      const pendingRes = await apiFetch('/api/tasks');
      if (!pendingRes.ok) return;
      const pendingData = await pendingRes.json();
      const tasks = pendingData.tasks || [];
      if (this.taskCount) this.taskCount.textContent = `${pendingData.count || 0} PENDING`;

      this.taskList.textContent = '';

      if (this.scheduleTab === 'history') {
        const histData = await fetchTaskHistoryApi(15);
        const history = Array.isArray(histData.history) ? histData.history : [];
        if (history.length === 0) {
          const li = document.createElement('li');
          li.className = 'task-item empty';
          li.textContent = 'No completed runs recorded yet.';
          this.taskList.appendChild(li);
          return;
        }
        for (const h of history) {
          const li = document.createElement('li');
          li.className = 'task-item';
          const time = document.createElement('span');
          time.className = 't-time';
          time.textContent = new Date(h.ranAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          const text = document.createElement('span');
          text.className = 't-text';
          text.textContent = `${h.status.toUpperCase()} · ${h.text}`;
          text.title = h.summary || '';
          li.appendChild(time);
          li.appendChild(text);
          this.taskList.appendChild(li);
        }
        return;
      }

      if (tasks.length === 0) {
        const li = document.createElement('li');
        li.className = 'task-item empty';
        li.textContent = 'Nothing scheduled — ask me to remind you of something, Boss.';
        this.taskList.appendChild(li);
        return;
      }
      for (const task of tasks) {
        const when = new Date(task.at);
        const sameDay = when.toDateString() === new Date().toDateString();
        const li = document.createElement('li');
        li.className = 'task-item';

        const main = document.createElement('div');
        main.className = 't-main';
        const time = document.createElement('span');
        time.className = 't-time';
        time.textContent = when.toLocaleString([], sameDay
          ? { hour: '2-digit', minute: '2-digit' }
          : { weekday: 'short', hour: '2-digit', minute: '2-digit' });
        const text = document.createElement('span');
        text.className = 't-text';
        text.textContent = task.text;
        main.appendChild(time);
        if (task.recurrence) {
          const rec = document.createElement('span');
          rec.className = 'recur-badge';
          rec.textContent = String(task.recurrence).toUpperCase();
          main.appendChild(rec);
        }
        main.appendChild(text);

        const actions = document.createElement('div');
        actions.className = 'inline-actions';
        const snoozeBtn = document.createElement('button');
        snoozeBtn.className = 'mini-hud-btn';
        snoozeBtn.textContent = '+10m';
        snoozeBtn.title = 'Snooze 10 minutes';
        snoozeBtn.addEventListener('click', async () => {
          soundFX.playClick();
          await snoozeTaskApi(task.id, 10);
          this.refreshTasks();
        });
        const cancelBtn = document.createElement('button');
        cancelBtn.className = 'mini-hud-btn danger';
        cancelBtn.textContent = '×';
        cancelBtn.title = 'Cancel scheduled item';
        cancelBtn.addEventListener('click', async () => {
          soundFX.playClick();
          await cancelTaskApi(task.id);
          this.refreshTasks();
        });
        actions.appendChild(snoozeBtn);
        actions.appendChild(cancelBtn);

        li.appendChild(main);
        li.appendChild(actions);
        this.taskList.appendChild(li);
      }
    } catch { /* optional surface */ }
  }

  /* ------------------------------------------------------------------------
     CONTROL CENTER DRAWER (Settings, MCP Servers, Soft-Trash)
     ------------------------------------------------------------------------ */
  async openControlCenter(tab = 'settings') {
    soundFX.playClick();
    this.settingsOverlay?.classList.add('active');
    await this.switchControlTab(tab);
  }

  async switchControlTab(tab) {
    this.settingsTabs?.querySelectorAll('.settings-tab').forEach(b => {
      b.classList.toggle('active', b.getAttribute('data-tab') === tab);
    });
    const map = { settings: 'paneSettings', mcp: 'paneMcp', trash: 'paneTrash' };
    Object.entries(map).forEach(([k, id]) => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('active', k === tab);
    });
    if (tab === 'settings') await this.loadSettingsForm();
    if (tab === 'mcp') await this.loadMcpList();
    if (tab === 'trash') await this.loadTrashList();
  }

  async loadSettingsForm() {
    try {
      const { settings } = await fetchSettingsApi();
      if (this.setProvider) this.setProvider.value = settings.primaryProvider || 'openrouter';
      if (this.setOpenRouterModel) this.setOpenRouterModel.value = settings.openrouterModel || '';
      if (this.setGroqModel) this.setGroqModel.value = settings.groqModel || '';
      if (this.setOllamaUrl) this.setOllamaUrl.value = settings.ollamaUrl || '';
      if (this.setOllamaModel) this.setOllamaModel.value = settings.ollamaModel || '';
      if (this.setVoiceId) this.setVoiceId.value = settings.elevenlabsVoiceId || '';
      if (this.settingsSaveMsg) this.settingsSaveMsg.textContent = '';
    } catch (e) {
      if (this.settingsSaveMsg) this.settingsSaveMsg.textContent = `Load error: ${e.message}`;
    }
  }

  async handleSaveSettings() {
    soundFX.playClick();
    try {
      await saveSettingsApi({
        primaryProvider: this.setProvider?.value,
        openrouterModel: this.setOpenRouterModel?.value.trim(),
        groqModel: this.setGroqModel?.value.trim(),
        ollamaUrl: this.setOllamaUrl?.value.trim(),
        ollamaModel: this.setOllamaModel?.value.trim(),
        elevenlabsVoiceId: this.setVoiceId?.value.trim()
      });
      if (this.settingsSaveMsg) this.settingsSaveMsg.textContent = 'Saved and applied live.';
      const health = await checkHealth();
      this.handleLinkHealth(health);
      this.logEvent('Runtime settings updated');
    } catch (e) {
      if (this.settingsSaveMsg) this.settingsSaveMsg.textContent = `Save failed: ${e.message}`;
    }
  }

  async loadMcpList() {
    if (!this.mcpServerList) return;
    try {
      const { servers } = await fetchMcpServersApi();
      this.mcpServerList.textContent = '';
      if (!servers || servers.length === 0) {
        const li = document.createElement('li');
        li.className = 'settings-list-item empty';
        li.textContent = 'No MCP servers configured yet.';
        this.mcpServerList.appendChild(li);
        return;
      }
      for (const s of servers) {
        const li = document.createElement('li');
        li.className = 'settings-list-item';

        const info = document.createElement('div');
        info.className = 's-item-info';
        const title = document.createElement('strong');
        title.textContent = `${s.name} (${s.id})`;
        const meta = document.createElement('span');
        meta.textContent = `${s.command} ${(s.args || []).join(' ')} · ${s.connected ? `ONLINE (${s.toolCount} tools)` : 'OFFLINE'} · ${s.readOnly ? 'READ-ONLY' : 'CONFIRMATION-GATED'}`;
        info.appendChild(title);
        info.appendChild(meta);

        const btns = document.createElement('div');
        btns.className = 'inline-actions';
        const toggleBtn = document.createElement('button');
        toggleBtn.className = 'mini-hud-btn';
        toggleBtn.textContent = s.connected ? 'DISCONNECT' : 'CONNECT';
        toggleBtn.addEventListener('click', async () => {
          soundFX.playClick();
          try {
            if (s.connected) await disconnectMcpServerApi(s.id);
            else await connectMcpServerApi(s.id);
          } catch (e) {
            if (this.mcpMsg) this.mcpMsg.textContent = e.message;
          }
          this.loadMcpList();
        });
        const delBtn = document.createElement('button');
        delBtn.className = 'mini-hud-btn danger';
        delBtn.textContent = '×';
        delBtn.addEventListener('click', async () => {
          soundFX.playClick();
          await removeMcpServerApi(s.id);
          this.loadMcpList();
        });
        btns.appendChild(toggleBtn);
        btns.appendChild(delBtn);

        li.appendChild(info);
        li.appendChild(btns);
        this.mcpServerList.appendChild(li);
      }
    } catch (e) {
      if (this.mcpMsg) this.mcpMsg.textContent = e.message;
    }
  }

  async handleAddMcpServer() {
    soundFX.playClick();
    const name = (this.mcpName?.value || '').trim();
    const command = (this.mcpCommand?.value || '').trim();
    const args = (this.mcpArgs?.value || '').trim().split(/\s+/).filter(Boolean);
    const readOnly = Boolean(this.mcpReadOnly?.checked);
    if (!name || !command) {
      if (this.mcpMsg) this.mcpMsg.textContent = 'Name and command are required.';
      return;
    }
    try {
      const res = await addMcpServerApi({ id: name, name, command, args, readOnly, enabled: true });
      this.mcpName.value = '';
      this.mcpCommand.value = '';
      this.mcpArgs.value = '';
      if (this.mcpMsg) {
        this.mcpMsg.textContent = res.connect?.ok
          ? `Connected (${res.connect.tools?.length || 0} tools loaded).`
          : `Saved (${res.connect?.error || 'offline'}).`;
      }
      this.loadMcpList();
    } catch (e) {
      if (this.mcpMsg) this.mcpMsg.textContent = `Error: ${e.message}`;
    }
  }

  async loadTrashList() {
    if (!this.trashList) return;
    try {
      const { items } = await fetchTrashApi();
      this.trashList.textContent = '';
      if (!items || items.length === 0) {
        const li = document.createElement('li');
        li.className = 'settings-list-item empty';
        li.textContent = 'Soft-trash is empty.';
        this.trashList.appendChild(li);
        return;
      }
      for (const item of items) {
        const li = document.createElement('li');
        li.className = 'settings-list-item';

        const info = document.createElement('div');
        info.className = 's-item-info';
        const title = document.createElement('strong');
        title.textContent = `${item.name} (${item.kind})`;
        const meta = document.createElement('span');
        meta.textContent = `${item.originalPath} · deleted ${new Date(item.deletedAt).toLocaleString()}`;
        info.appendChild(title);
        info.appendChild(meta);

        const restoreBtn = document.createElement('button');
        restoreBtn.className = 'mini-hud-btn';
        restoreBtn.textContent = 'RESTORE';
        restoreBtn.addEventListener('click', async () => {
          soundFX.playClick();
          await restoreTrashApi(item.id);
          this.logEvent(`Restored ${item.name}`);
          this.loadTrashList();
        });

        li.appendChild(info);
        li.appendChild(restoreBtn);
        this.trashList.appendChild(li);
      }
    } catch { /* ignore */ }
  }

  async handleEmptyTrash() {
    if (!window.confirm('Permanently erase all items in F.R.I.D.A.Y. soft-trash? This cannot be undone.')) return;
    soundFX.playClick();
    await emptyTrashApi();
    this.logEvent('Soft-trash emptied');
    this.loadTrashList();
  }

  /* ------------------------------------------------------------------------
     PROACTIVE NOTIFICATIONS (with one-click Snooze!)
     ------------------------------------------------------------------------ */
  async pollNotifications() {
    try {
      const stored = localStorage.getItem('friday_last_notify_id');
      if (this.lastNotifyId === null) {
        this.lastNotifyId = (stored === null || stored === '') ? -1 : Number(stored);
      }
      const seeding = this.lastNotifyId < 0;
      const url = seeding ? '/api/notifications' : `/api/notifications?since=${this.lastNotifyId}`;
      const res = await apiFetch(url);
      if (!res.ok) return;
      const data = await res.json();

      if (typeof data.latestId === 'number') {
        this.lastNotifyId = data.latestId;
        localStorage.setItem('friday_last_notify_id', String(data.latestId));
      }
      for (const item of data.notifications || []) this.deliverNotification(item);
    } catch { /* next poll retries */ }
  }

  deliverNotification(item) {
    const body = String(item.body || '').trim();
    if (!body) return;
    this.logEvent(`Alert — ${body.slice(0, 60)}`);
    this.showNotificationToast(item.title || 'F.R.I.D.A.Y.', body, item.jobId || null);
    if (item.speak !== false) this.voiceEngine.speak(body);
    this.refreshTasks();
  }

  showNotificationToast(title, body, jobId = null) {
    if (!this.notifyToasts) return;
    while (this.notifyToasts.children.length >= 3) {
      this.notifyToasts.removeChild(this.notifyToasts.firstChild);
    }
    const toast = document.createElement('div');
    toast.className = 'notify-toast';
    const head = document.createElement('span');
    head.className = 'n-title';
    head.textContent = title;
    const text = document.createElement('span');
    text.className = 'n-body';
    text.textContent = body;
    toast.appendChild(head);
    toast.appendChild(text);

    const remove = () => { if (toast.parentNode) toast.parentNode.removeChild(toast); };

    if (jobId) {
      const snooze = document.createElement('button');
      snooze.className = 'mini-hud-btn';
      snooze.textContent = 'SNOOZE 10m';
      snooze.addEventListener('click', async () => {
        soundFX.playClick();
        await snoozeTaskApi(jobId, 10).catch(() => {});
        this.refreshTasks();
        remove();
      });
      toast.appendChild(snooze);
    }

    const dismiss = document.createElement('button');
    dismiss.className = 'n-dismiss';
    dismiss.textContent = '×';
    dismiss.addEventListener('click', () => { soundFX.playClick(); remove(); });
    toast.appendChild(dismiss);

    this.notifyToasts.appendChild(toast);
    setTimeout(remove, 15000);
  }

  /* ------------------------------------------------------------------------
     USER COMMAND PIPELINE + STREAMING MARKDOWN & SENTENCE-CHUNKED TTS
     ------------------------------------------------------------------------ */
  async handleUserCommand(rawText = null) {
    const text = (rawText || this.cmdInput.value).trim();
    const attachments = this.pendingAttachments.slice();
    if (!text && attachments.length === 0) return;

    const displayPrompt = text || `Analyze ${attachments.length} attached file(s)`;
    this.cmdInput.value = '';
    this.pendingAttachments = [];
    this.renderAttachmentStrip();

    this.uiManager.appendChatMessage('user', displayPrompt, { attachments });
    soundFX.playClick();
    this.logEvent(`Command: ${displayPrompt.slice(0, 60)}`);

    const clean = stripWakeWord(displayPrompt);

    if (STOP_WORDS.includes(clean)) {
      this.stopActiveTask();
      this.uiManager.appendChatMessage('friday', 'Standing by, Boss.');
      return;
    }

    if (/\b(diagnostic|full scan|scan all|system check)\b/.test(clean) && attachments.length === 0) {
      this.diagnosticsManager.run();
      return;
    }

    const thinkingId = this.uiManager.showThinkingIndicator();
    this.uiManager.updateVoiceUIStatus('thinking');
    this._streamBuffer = '';
    this._spokenOffset = 0;

    if (this.currentTaskController) this.currentTaskController.abort();
    this.currentTaskController = new AbortController();
    this.updateStopButtonVisibility();
    const signal = this.currentTaskController.signal;

    try {
      const screenFrame = this.screenShare.enabled ? this.screenShare.captureFrame() : null;
      const result = await runAgent(
        [...this.conversation, { role: 'user', content: clean }],
        {
          signal,
          screenFrame,
          attachments,
          sessionId: this.currentSessionId,
          onEvent: (evt) => this.handleAgentEvent(evt, thinkingId)
        }
      );
      if (signal.aborted) return;
      this.processAgentResult(result, thinkingId, clean);
    } catch (err) {
      if (signal.aborted) {
        document.getElementById(thinkingId)?.remove();
        this._streamBuffer = '';
        this._spokenOffset = 0;
        return;
      }
      console.warn('Neural link error:', err && err.message);
      this.markDegraded();
      this.logEvent('Neural link error - local fallback');
      const fallback = this.localReply(clean);
      this.uiManager.resolveThinkingIndicator(thinkingId, fallback);
      this.voiceEngine.speak(fallback);
    } finally {
      if (this.currentTaskController && this.currentTaskController.signal === signal) {
        this.currentTaskController = null;
      }
      this.updateStopButtonVisibility();
    }
  }

  /** Streams Markdown live and queues completed sentences for low-latency TTS. */
  handleAgentEvent(evt, thinkingId) {
    if (evt.type === 'reset') {
      this._streamBuffer = '';
      this._spokenOffset = 0;
      this.voiceEngine.stopSpeaking();
      this.uiManager.updateStreamingIndicator(thinkingId, '');
      return;
    }
    if (evt.type === 'delta') {
      this._streamBuffer = (this._streamBuffer || '') + evt.text;
      this.uiManager.updateStreamingIndicator(thinkingId, this._streamBuffer);

      // Flush finished sentences to streaming TTS (skip inside fenced code blocks)
      const inFence = (this._streamBuffer.match(/```/g) || []).length % 2 === 1;
      if (!inFence && this.voiceEngine.voiceOutputEnabled) {
        const tail = this._streamBuffer.slice(this._spokenOffset);
        const match = /^([\s\S]*?[.!?])(?:\s+|$)/.exec(tail);
        if (match && match[1].trim().length >= 16) {
          this._spokenOffset += match[0].length;
          this.voiceEngine.enqueueSpeech(match[1].trim());
        }
      }
      return;
    }
    if (evt.type === 'tool') {
      this.uiManager.appendActionNote(`RUNNING — ${evt.name}…`);
      this.logEvent(`${evt.name} running`);
    }
  }

  processAgentResult(result, thinkingId, userText) {
    const streamedSoFar = this._spokenOffset;
    this._streamBuffer = '';
    this._spokenOffset = 0;

    if (result && result.error) throw new Error(result.error);

    if (result.pending) {
      this.voiceEngine.stopSpeaking();
      const message = `Awaiting your approval, Boss. ${result.pending.description}`;
      this.uiManager.resolveThinkingIndicator(thinkingId, message);
      this.uiManager.appendConfirmation(
        result.pending.description,
        () => this.resolveConfirmation(result.pending.token, true),
        () => this.resolveConfirmation(result.pending.token, false)
      );
      this.logEvent(`Confirmation required: ${result.pending.tool}`);
      this.voiceEngine.speak(message);
      this.uiManager.updateVoiceUIStatus('standby');
      return;
    }

    this.displayActions(result.actions);

    const reply = (result.reply || '').trim() || 'Task executed, Boss.';
    if (userText) {
      this.conversation.push({ role: 'user', content: userText });
      this.conversation.push({ role: 'assistant', content: reply });
      this.conversation = this.conversation.slice(-MAX_CONTEXT_MESSAGES);
    }

    this.markHealthy();
    this.uiManager.resolveThinkingIndicator(thinkingId, reply);
    this.uiManager.updateVoiceUIStatus('standby');

    // Speak only the unspoken remainder if sentences already started streaming!
    const remainder = streamedSoFar > 0 && streamedSoFar < reply.length
      ? reply.slice(streamedSoFar).trim()
      : (streamedSoFar === 0 ? reply : '');
    if (remainder) {
      if (streamedSoFar > 0) this.voiceEngine.enqueueSpeech(remainder);
      else this.voiceEngine.speak(remainder);
    }

    this.refreshMemoryCore();
    this.refreshTasks();
    this.refreshKnowledge();
    this.refreshAuditLog();
    this.refreshRoutines();
    this.directiveManager.refresh();
    // Refresh session title in dropdown after first turn
    fetchSessions().then(({ sessions }) => {
      if (Array.isArray(sessions)) {
        this.sessions = sessions;
        this.renderSessionDropdown();
      }
    }).catch(() => {});
  }

  static ACTION_LABELS = {
    open_desktop_app: 'APP LAUNCH',
    execute_macro: 'MACRO',
    search_web_app: 'WEB OPEN',
    play_media: 'MEDIA',
    change_system_volume: 'VOLUME',
    control_media: 'MEDIA CONTROL',
    fetch_system_status: 'SYSTEM STATUS',
    fetch_battery_status: 'BATTERY',
    search_local_files: 'FILE SEARCH',
    list_dir: 'DIRECTORY SCAN',
    read_file: 'FILE READ',
    write_file: 'FILE WRITE',
    edit_file: 'FILE EDIT',
    move_path: 'FILE MOVE',
    create_folder: 'FOLDER CREATE',
    delete_path: 'SOFT-TRASH',
    restore_deleted_file: 'TRASH RESTORE',
    create_document: 'DOCUMENT',
    search_web_summary: 'WEB READ',
    inspect_and_interact_web: 'WEB AGENT',
    analyze_screen: 'SCREEN ANALYSIS',
    remember_fact: 'MEMORY WRITE',
    recall_facts: 'MEMORY RECALL',
    forget_fact: 'MEMORY ERASE',
    set_reminder: 'REMINDER SET',
    schedule_task: 'SCHEDULE TASK',
    list_tasks: 'SCHEDULE READ',
    cancel_task: 'REMINDER CANCEL',
    send_notification: 'NOTIFY',
    index_folder: 'KNOWLEDGE INDEX',
    search_knowledge: 'KNOWLEDGE SEARCH',
    ask_my_document: 'DOCUMENT Q&A',
    run_command: 'COMMAND',
    manage_directives: 'DIRECTIVES',
    manage_routines: 'ROUTINES',
    run_routine: 'RUN ROUTINE',
    read_clipboard: 'CLIPBOARD READ',
    write_clipboard: 'CLIPBOARD WRITE',
    git_summary: 'GIT SUMMARY',
    search_code: 'CODE SEARCH',
    run_tests: 'TEST RUNNER',
    daily_briefing: 'DAILY BRIEFING'
  };

  displayActions(actions) {
    for (const action of actions || []) {
      const verdict = action.decision === 'denied' ? 'BLOCKED BY POLICY'
        : action.decision === 'cancelled' ? 'DECLINED'
        : 'EXECUTED';
      const label = FridayApp.ACTION_LABELS[action.tool] || action.tool.replace(/_/g, ' ').toUpperCase();
      const summary = String(action.summary || 'done').split('\n')[0].slice(0, 140);
      this.uiManager.appendActionNote(`${verdict} — ${label}: ${summary}`);
      this.logEvent(`${action.tool} ${action.decision}`);
    }
  }

  async resolveConfirmation(token, approved) {
    soundFX.playClick();
    this.uiManager.updateVoiceUIStatus('thinking');
    this._streamBuffer = '';
    this._spokenOffset = 0;
    const thinkingId = this.uiManager.showThinkingIndicator();
    try {
      const result = await runAgent([], {
        confirmToken: approved ? token : null,
        cancelToken: approved ? null : token,
        sessionId: this.currentSessionId
      });
      this.processAgentResult(result, thinkingId, null);
    } catch (err) {
      console.warn('Confirmation error:', err && err.message);
      this.uiManager.resolveThinkingIndicator(thinkingId, 'I could not complete that action, Boss.');
      this.uiManager.updateVoiceUIStatus('standby');
    }
  }

  localReply(clean) {
    const t = String(clean || '').toLowerCase();
    if (/\b(battery|power level)\b/.test(t)) {
      const battery = this.telemetryMonitor ? this.telemetryMonitor.battery : null;
      return battery
        ? `Battery is at ${Math.round(battery.level * 100)} percent, Boss.`
        : 'Battery data is unavailable on this device, Boss.';
    }
    if (/\b(time|clock)\b/.test(t)) return `It is ${new Date().toLocaleTimeString()}, Boss.`;
    if (/\b(network|connection|latency|link)\b/.test(t)) {
      return this.lastLinkHealth
        ? `Link latency is about ${this.lastLinkHealth.latencyMs} milliseconds, Boss.`
        : 'No link telemetry available, Boss.';
    }
    return "I couldn't reach my core systems for that, Boss.";
  }

  speakAndLog(text) {
    this.uiManager.appendChatMessage('friday', text);
    this.voiceEngine.speak(text);
  }

  startClockTicker() {
    const update = () => {
      const now = new Date();
      this.clockDisplay.textContent = now.toTimeString().split(' ')[0];
    };
    update();
    setInterval(update, 1000);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.fridayApp = new FridayApp();
});
