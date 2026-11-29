/* ==========================================================================
   F.R.I.D.A.Y. // CORE APPLICATION CONTROLLER
   Coordinates the Stark Tactical HUD:
     - Agent loop via same-origin /api/agent (SSE streaming + Markdown)
     - Voice in/out via VoiceEngine (wake-word, Mic Mute, Ctrl+Space PTT,
       sentence-chunked streaming TTS)
     - Modular HUD controllers under js/hud/ (sessions + attachments,
       live side-panels, Control Center drawer).
   ========================================================================== */

import { soundFX } from './js/sound-fx.js';
import { UIManager } from './js/ui-manager.js';
import { VoiceEngine } from './js/voice.js';
import { runAgent, checkHealth } from './js/ai-client.js';
import { HologramVisualizer } from './js/visualizer.js';
import { TelemetryMonitor } from './js/telemetry.js';
import { DirectiveManager } from './js/directives.js';
import { DiagnosticsManager } from './js/diagnostics.js';
import { ScreenShareManager } from './js/screen.js';
import { SessionsAttachmentsController } from './js/hud/sessions-attachments.js';
import { ControlCenterController } from './js/hud/control-center.js';
import { HudPanelsController } from './js/hud/panels.js';

const MAX_CONTEXT_MESSAGES = 16;
const STOP_WORDS = ['stop', 'quiet', 'cancel', 'shut up', 'pause'];

function stripWakeWord(text) {
  return String(text || '').toLowerCase().replace(/^(friday|hey friday|ok friday|hi friday)[,\s]*/i, '').trim();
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
    this.sessionsCtrl = new SessionsAttachmentsController(this);
    this.controlCenter = new ControlCenterController(this);
    this.panels = new HudPanelsController(this);

    this.visualizer.start();
    this.initEventListeners();
    this.initVoiceCallbacks();
    this.startClockTicker();
    this.telemetryMonitor.start();
    this.directiveManager.loadPersistentData();
    this.requestLocation();
    this.bootstrap();
    this.panels.startPolling();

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

    this.btnStopTask?.addEventListener('click', () => this.stopActiveTask());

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

    // Directives
    this.btnAddDirective.addEventListener('click', () => this.directiveManager.addDirectiveFromInput());
    this.directiveInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.directiveManager.addDirectiveFromInput();
    });

    // Diagnostic overlay dismiss
    this.btnDismissProtocol.addEventListener('click', () => {
      soundFX.playClick();
      this.protocolOverlay.classList.remove('active');
    });

    // Delegate modular controller listeners
    this.sessionsCtrl.bindEvents();
    this.panels.bindEvents();
    this.controlCenter.bindEvents();
  }

  /* ------------------------------------------------------------------------
     VOICE CALLBACKS & INTERRUPT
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
    this.btnStopTask.hidden = !(this.currentTaskController || this.voiceEngine.isSpeaking);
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
     BOOTSTRAP, LINK HEALTH, LOCATION & TICKER
     ------------------------------------------------------------------------ */
  async bootstrap() {
    this.logEvent('Interface initialised');
    const health = await checkHealth();
    this.handleLinkHealth(health);

    await this.sessionsCtrl.loadSessions();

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

  logEvent(message) {
    this.tickerEvents.push(message);
    if (this.tickerEvents.length > 6) this.tickerEvents.shift();
    if (this.tickerText) this.tickerText.textContent = this.tickerEvents.join('  //  ');
    this.activityLog.unshift({ time: new Date(), message });
    if (this.activityLog.length > 8) this.activityLog.pop();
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
    this.sessionsCtrl.renderAttachmentStrip();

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

    const remainder = streamedSoFar > 0 && streamedSoFar < reply.length
      ? reply.slice(streamedSoFar).trim()
      : (streamedSoFar === 0 ? reply : '');
    if (remainder) {
      if (streamedSoFar > 0) this.voiceEngine.enqueueSpeech(remainder);
      else this.voiceEngine.speak(remainder);
    }

    this.panels.refreshAllAfterTurn();
    this.directiveManager.refresh();
    this.sessionsCtrl.refreshSessionTitles();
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
