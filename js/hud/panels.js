/* ==========================================================================
   F.R.I.D.A.Y. // HUD — LIVE SIDE-PANEL CONTROLLERS
   Host telemetry, persisted audit viewer, routines, memory core CRUD,
   knowledge base + async indexing jobs, schedule + history, and toasts.
   ========================================================================== */

import { soundFX } from '../sound-fx.js';
import {
  apiFetch,
  fetchTelemetry,
  fetchAudit,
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
  cancelJobApi
} from '../ai-client.js';

function formatUptime(sec) {
  const s = Number(sec) || 0;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export class HudPanelsController {
  constructor(app) {
    this.app = app;
  }

  bindEvents() {
    const app = this.app;

    app.btnDailyBriefing?.addEventListener('click', () => {
      app.cmdInput.value = 'Friday, give me my daily briefing';
      app.handleUserCommand();
    });
    app.btnRunDiagnostics.addEventListener('click', () => app.diagnosticsManager.run());
    app.btnAddRoutine?.addEventListener('click', () => this.promptCreateRoutine());

    app.btnAddMemory?.addEventListener('click', () => this.handleAddMemory());
    app.memoryValInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.handleAddMemory();
    });

    app.btnIndexKnowledge?.addEventListener('click', () => this.indexKnowledge());
    app.btnWatchKnowledge?.addEventListener('click', () => this.toggleWatchKnowledge());
    app.btnCancelKnowledgeJob?.addEventListener('click', () => this.cancelActiveKnowledgeJob());

    app.scheduleTabBar?.querySelectorAll('[data-sched-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        app.scheduleTab = btn.getAttribute('data-sched-tab') || 'pending';
        app.scheduleTabBar.querySelectorAll('[data-sched-tab]').forEach(b => b.classList.toggle('active', b === btn));
        this.refreshTasks();
      });
    });

    app.auditFilterBar?.querySelectorAll('[data-audit-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        app.auditFilter = btn.getAttribute('data-audit-filter') || '';
        app.auditFilterBar.querySelectorAll('[data-audit-filter]').forEach(b => b.classList.toggle('active', b === btn));
        this.refreshAuditLog();
      });
    });
  }

  startPolling() {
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
  }

  refreshAllAfterTurn() {
    this.refreshMemoryCore();
    this.refreshTasks();
    this.refreshKnowledge();
    this.refreshAuditLog();
    this.refreshRoutines();
  }

  /* ------------------------------------------------------------------------
     HOST TELEMETRY
     ------------------------------------------------------------------------ */
  async refreshHostTelemetry() {
    const app = this.app;
    try {
      const data = await fetchTelemetry();
      if (app.hostPlatformTag) {
        app.hostPlatformTag.textContent = `${String(data.platform || 'HOST').toUpperCase()} · ${formatUptime(data.uptimeSec)}`;
      }
      if (app.hostCpuVal && data.cpu) {
        const pct = data.cpu.percent;
        app.hostCpuVal.textContent = pct === null ? `${data.cpu.cores} CORES` : `${pct}% (${data.cpu.cores}c)`;
        if (app.hostCpuBar) app.hostCpuBar.style.width = `${pct ?? 0}%`;
      }
      if (app.hostRamVal && data.memory) {
        app.hostRamVal.textContent = `${data.memory.usedGB}/${data.memory.totalGB} GB (${data.memory.percent}%)`;
        if (app.hostRamBar) app.hostRamBar.style.width = `${data.memory.percent}%`;
      }
      if (app.hostDiskVal && data.disk) {
        app.hostDiskVal.textContent = data.disk.percent !== null
          ? `${data.disk.usedGB}/${data.disk.totalGB} GB (${data.disk.percent}%)`
          : 'N/A';
        if (app.hostDiskBar) app.hostDiskBar.style.width = `${data.disk.percent ?? 0}%`;
      }
    } catch { /* optional surface */ }
  }

  /* ------------------------------------------------------------------------
     PERSISTED SECURITY AUDIT LOG
     ------------------------------------------------------------------------ */
  async refreshAuditLog() {
    const app = this.app;
    if (!app.activityList) return;
    try {
      const data = await fetchAudit({ limit: 14, decision: app.auditFilter });
      const entries = Array.isArray(data.entries) ? data.entries : [];
      app.activityList.textContent = '';

      if (entries.length === 0) {
        const li = document.createElement('li');
        li.className = 'activity-item empty';
        li.textContent = app.auditFilter ? `No ${app.auditFilter.toUpperCase()} audit entries.` : 'No audit events recorded yet.';
        app.activityList.appendChild(li);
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
        app.activityList.appendChild(li);
      }
    } catch { /* fallback quietly */ }
  }

  /* ------------------------------------------------------------------------
     NAMED ROUTINES
     ------------------------------------------------------------------------ */
  async refreshRoutines() {
    const app = this.app;
    if (!app.routineList) return;
    try {
      const data = await fetchRoutinesApi();
      const routines = Array.isArray(data.routines) ? data.routines : [];
      app.routineList.textContent = '';
      if (routines.length === 0) {
        const li = document.createElement('li');
        li.className = 'routine-item empty';
        li.textContent = 'No custom routines saved yet — click + ROUTINE or ask F.R.I.D.A.Y. to save one.';
        app.routineList.appendChild(li);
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
          app.cmdInput.value = `Friday, run routine "${r.name}"`;
          app.handleUserCommand();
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
        app.routineList.appendChild(li);
      }
    } catch { /* optional surface */ }
  }

  async promptCreateRoutine() {
    const app = this.app;
    const name = window.prompt('Routine name (e.g. Morning Dev):');
    if (!name || !name.trim()) return;
    const rawApps = window.prompt('Steps to open (comma-separated apps or URLs, e.g. vscode, https://github.com):');
    if (!rawApps || !rawApps.trim()) return;
    const steps = rawApps.split(',').map(s => s.trim()).filter(Boolean).map(item => (
      /^https?:\/\//i.test(item) ? { type: 'url', target: item } : { type: 'app', target: item }
    ));
    if (!steps.length) return;
    try {
      await saveRoutineApi({ name: name.trim(), steps });
      soundFX.playSuccess();
      app.logEvent(`Routine saved: ${name.trim()}`);
      this.refreshRoutines();
    } catch (e) {
      app.uiManager.appendChatMessage('friday', `Could not save routine: ${e.message}`);
    }
  }

  /* ------------------------------------------------------------------------
     MEMORY CORE (inline Add, Edit, Delete)
     ------------------------------------------------------------------------ */
  async handleAddMemory() {
    const app = this.app;
    const key = (app.memoryKeyInput?.value || '').trim();
    const val = (app.memoryValInput?.value || '').trim();
    if (!key || !val) return;
    try {
      await addMemoryFactApi(key, val);
      app.memoryKeyInput.value = '';
      app.memoryValInput.value = '';
      soundFX.playSuccess();
      this.refreshMemoryCore();
    } catch (e) {
      app.uiManager.appendActionNote(`MEMORY ERROR — ${e.message}`);
    }
  }

  async refreshMemoryCore() {
    const app = this.app;
    try {
      const res = await apiFetch('/api/memory');
      if (!res.ok) return;
      const data = await res.json();
      const facts = Array.isArray(data.facts) ? data.facts : [];
      const count = Number(data.factsCount) || 0;
      if (app.memoryCount) app.memoryCount.textContent = `${count} FACT${count === 1 ? '' : 'S'}`;
      if (!app.memoryList) return;
      app.memoryList.textContent = '';

      if (facts.length === 0) {
        const li = document.createElement('li');
        li.className = 'memory-item empty';
        li.textContent = 'No memories stored yet — add one above or tell me to remember something, Boss.';
        app.memoryList.appendChild(li);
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
        app.memoryList.appendChild(li);
      }
    } catch { /* optional surface */ }
  }

  /* ------------------------------------------------------------------------
     KNOWLEDGE BASE (custom folder, async job progress, watch, remove)
     ------------------------------------------------------------------------ */
  async refreshKnowledge() {
    const app = this.app;
    if (!app.knowledgeList) return;
    try {
      const res = await apiFetch('/api/knowledge/stats');
      if (!res.ok) return;
      const data = await res.json();
      app.watchedKnowledgePaths = Array.isArray(data.watched) ? data.watched : [];
      if (app.btnWatchKnowledge) {
        const watching = app.watchedKnowledgePaths.length > 0;
        app.btnWatchKnowledge.classList.toggle('active', watching);
        app.btnWatchKnowledge.textContent = watching ? `WATCHING (${app.watchedKnowledgePaths.length})` : 'WATCH';
      }
      if (app.knowledgeCount) {
        const n = data.sources || 0;
        app.knowledgeCount.textContent = `${n} SOURCE${n === 1 ? '' : 'S'}`;
      }
      app.knowledgeList.textContent = '';
      const rows = (data.top || []).slice(0, 5);
      if (rows.length === 0) {
        const li = document.createElement('li');
        li.className = 'kn-item empty';
        li.textContent = 'No documents indexed — choose a folder and click INDEX, Boss.';
        app.knowledgeList.appendChild(li);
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
        app.knowledgeList.appendChild(li);
      }
      if (data.embedder) {
        const li = document.createElement('li');
        li.className = 'kn-item empty';
        li.textContent = `${data.chunks || 0} chunks · ${data.embedder}`;
        app.knowledgeList.appendChild(li);
      }
    } catch { /* optional surface */ }
  }

  async indexKnowledge() {
    const app = this.app;
    const target = (app.knowledgePathInput?.value || 'documents').trim() || 'documents';
    const visionOcr = Boolean(app.chkVisionOcr?.checked);
    soundFX.playClick();
    app.logEvent(`Indexing ${target}…`);
    try {
      const data = await indexKnowledgeAsyncApi(target, visionOcr);
      app.activeKnowledgeJobId = data.job?.id || null;
      this.pollBackgroundJobs();
    } catch (e) {
      app.logEvent('Indexing denied/failed');
      app.uiManager.appendChatMessage('friday', `I could not index "${target}", Boss: ${e.message}`);
    }
  }

  async toggleWatchKnowledge() {
    const app = this.app;
    const target = (app.knowledgePathInput?.value || 'documents').trim() || 'documents';
    soundFX.playClick();
    try {
      if (app.watchedKnowledgePaths.length > 0) {
        for (const p of app.watchedKnowledgePaths) await unwatchKnowledgeApi(p);
        app.logEvent('Folder watcher stopped');
      } else {
        await watchKnowledgeApi(target);
        app.logEvent(`Watching ${target}`);
      }
      await this.refreshKnowledge();
    } catch (e) {
      app.uiManager.appendChatMessage('friday', `Could not update folder watch: ${e.message}`);
    }
  }

  async cancelActiveKnowledgeJob() {
    const app = this.app;
    if (!app.activeKnowledgeJobId) return;
    soundFX.playClick();
    try {
      await cancelJobApi(app.activeKnowledgeJobId);
      app.logEvent('Indexing cancelled');
    } catch { /* ignore */ }
  }

  async pollBackgroundJobs() {
    const app = this.app;
    if (!app.knowledgeJobBar) return;
    try {
      const data = await fetchJobsApi();
      const jobs = Array.isArray(data.jobs) ? data.jobs : [];
      const active = jobs.find(j => j.status === 'running' || j.status === 'queued');
      if (active) {
        app.activeKnowledgeJobId = active.id;
        app.knowledgeJobBar.hidden = false;
        const pct = typeof active.progress === 'number' ? active.progress : 15;
        if (app.knowledgeJobLabel) app.knowledgeJobLabel.textContent = active.message || active.label;
        if (app.knowledgeJobFill) app.knowledgeJobFill.style.width = `${pct}%`;
        return;
      }
      if (app.activeKnowledgeJobId) {
        const finished = jobs.find(j => j.id === app.activeKnowledgeJobId);
        app.activeKnowledgeJobId = null;
        app.knowledgeJobBar.hidden = true;
        if ((finished?.status === 'completed' || finished?.status === 'done') && finished.result) {
          app.logEvent(`Indexed ${finished.result.indexed} file(s)`);
          this.refreshKnowledge();
        }
      } else {
        app.knowledgeJobBar.hidden = true;
      }
    } catch { /* optional */ }
  }

  /* ------------------------------------------------------------------------
     SCHEDULE (pending + recurrence + snooze/cancel + run history)
     ------------------------------------------------------------------------ */
  async refreshTasks() {
    const app = this.app;
    if (!app.taskList) return;
    try {
      const pendingRes = await apiFetch('/api/tasks');
      if (!pendingRes.ok) return;
      const pendingData = await pendingRes.json();
      const tasks = pendingData.tasks || [];
      if (app.taskCount) app.taskCount.textContent = `${pendingData.count || 0} PENDING`;

      app.taskList.textContent = '';

      if (app.scheduleTab === 'history') {
        const histData = await fetchTaskHistoryApi(15);
        const history = Array.isArray(histData.history) ? histData.history : [];
        if (history.length === 0) {
          const li = document.createElement('li');
          li.className = 'task-item empty';
          li.textContent = 'No completed runs recorded yet.';
          app.taskList.appendChild(li);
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
          app.taskList.appendChild(li);
        }
        return;
      }

      if (tasks.length === 0) {
        const li = document.createElement('li');
        li.className = 'task-item empty';
        li.textContent = 'Nothing scheduled — ask me to remind you of something, Boss.';
        app.taskList.appendChild(li);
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
        app.taskList.appendChild(li);
      }
    } catch { /* optional surface */ }
  }

  /* ------------------------------------------------------------------------
     PROACTIVE NOTIFICATIONS (with one-click Snooze)
     ------------------------------------------------------------------------ */
  async pollNotifications() {
    const app = this.app;
    try {
      const stored = localStorage.getItem('friday_last_notify_id');
      if (app.lastNotifyId === null) {
        app.lastNotifyId = (stored === null || stored === '') ? -1 : Number(stored);
      }
      const seeding = app.lastNotifyId < 0;
      const url = seeding ? '/api/notifications' : `/api/notifications?since=${app.lastNotifyId}`;
      const res = await apiFetch(url);
      if (!res.ok) return;
      const data = await res.json();

      if (typeof data.latestId === 'number') {
        app.lastNotifyId = data.latestId;
        localStorage.setItem('friday_last_notify_id', String(data.latestId));
      }
      for (const item of data.notifications || []) this.deliverNotification(item);
    } catch { /* next poll retries */ }
  }

  deliverNotification(item) {
    const app = this.app;
    const body = String(item.body || '').trim();
    if (!body) return;
    app.logEvent(`Alert — ${body.slice(0, 60)}`);
    this.showNotificationToast(item.title || 'F.R.I.D.A.Y.', body, item.jobId || null);
    if (item.speak !== false) app.voiceEngine.speak(body);
    this.refreshTasks();
  }

  showNotificationToast(title, body, jobId = null) {
    const app = this.app;
    if (!app.notifyToasts) return;
    while (app.notifyToasts.children.length >= 3) {
      app.notifyToasts.removeChild(app.notifyToasts.firstChild);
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

    app.notifyToasts.appendChild(toast);
    setTimeout(remove, 15000);
  }
}
