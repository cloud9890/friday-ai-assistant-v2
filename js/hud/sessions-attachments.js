/* ==========================================================================
   F.R.I.D.A.Y. // HUD — SESSIONS & MULTIMODAL ATTACHMENTS CONTROLLER
   Manages persistent multi-session chat switching/creation/deletion/export
   and multimodal file/image attachments (picker, paste, drag & drop).
   ========================================================================== */

import { soundFX } from '../sound-fx.js';
import {
  fetchSessions,
  createSessionApi,
  fetchSessionApi,
  deleteSessionApi,
  exportSessionUrl
} from '../ai-client.js';

const MAX_CONTEXT_MESSAGES = 16;
const MAX_ATTACHMENTS = 5;
const MAX_TEXT_FILE_BYTES = 200_000;
const MAX_IMAGE_BYTES = 3_500_000;

export class SessionsAttachmentsController {
  constructor(app) {
    this.app = app;
  }

  bindEvents() {
    const app = this.app;

    app.btnAttachFile?.addEventListener('click', () => app.fileAttachInput?.click());
    app.fileAttachInput?.addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      for (const f of files) await this.addAttachmentFile(f);
      e.target.value = '';
    });

    app.cmdInput?.addEventListener('paste', async (e) => {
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

    if (app.terminalCard) {
      app.terminalCard.addEventListener('dragover', (e) => {
        e.preventDefault();
        app.terminalCard.classList.add('drag-over');
      });
      app.terminalCard.addEventListener('dragleave', () => {
        app.terminalCard.classList.remove('drag-over');
      });
      app.terminalCard.addEventListener('drop', async (e) => {
        e.preventDefault();
        app.terminalCard.classList.remove('drag-over');
        const files = Array.from(e.dataTransfer?.files || []);
        for (const f of files) await this.addAttachmentFile(f);
      });
    }

    app.sessionSelect?.addEventListener('change', () => this.switchSession(app.sessionSelect.value));
    app.btnNewSession?.addEventListener('click', () => this.startNewSession());
    app.btnExportSession?.addEventListener('click', () => {
      if (!app.currentSessionId) return;
      soundFX.playClick();
      window.open(exportSessionUrl(app.currentSessionId), '_blank', 'noopener');
    });
    app.btnDeleteSession?.addEventListener('click', () => this.deleteCurrentSession());
  }

  async loadSessions() {
    const app = this.app;
    try {
      const data = await fetchSessions();
      app.sessions = Array.isArray(data.sessions) ? data.sessions : [];
      if (app.sessions.length === 0) {
        const created = await createSessionApi('New Session');
        if (created.session) app.sessions = [created.session];
      }
      this.renderSessionDropdown();
      const targetId = app.currentSessionId && app.sessions.some(s => s.id === app.currentSessionId)
        ? app.currentSessionId
        : app.sessions[0]?.id;
      if (targetId) await this.switchSession(targetId, { silent: true });
    } catch (e) {
      console.warn('Sessions load failed:', e && e.message);
    }
  }

  refreshSessionTitles() {
    fetchSessions().then(({ sessions }) => {
      if (Array.isArray(sessions)) {
        this.app.sessions = sessions;
        this.renderSessionDropdown();
      }
    }).catch(() => {});
  }

  renderSessionDropdown() {
    const app = this.app;
    if (!app.sessionSelect) return;
    app.sessionSelect.textContent = '';
    for (const s of app.sessions) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.title || 'New Session';
      if (s.id === app.currentSessionId) opt.selected = true;
      app.sessionSelect.appendChild(opt);
    }
  }

  async switchSession(id, { silent = false } = {}) {
    const app = this.app;
    if (!id) return;
    try {
      const data = await fetchSessionApi(id);
      if (!data.session) return;
      app.currentSessionId = data.session.id;
      if (app.sessionSelect) app.sessionSelect.value = app.currentSessionId;
      app.uiManager.clearChatStream();
      app.conversation = [];
      for (const m of data.session.messages || []) {
        const author = m.role === 'user' ? 'user' : 'friday';
        app.uiManager.appendChatMessage(author, m.content, { timestamp: m.ts });
        app.conversation.push({ role: m.role, content: m.content });
      }
      app.conversation = app.conversation.slice(-MAX_CONTEXT_MESSAGES);
      if (!silent) {
        soundFX.playClick();
        app.logEvent(`Session: ${data.session.title}`);
      }
    } catch (e) {
      console.warn('Switch session failed:', e && e.message);
    }
  }

  async startNewSession() {
    const app = this.app;
    soundFX.playClick();
    try {
      const data = await createSessionApi('New Session');
      if (data.session) {
        app.sessions.unshift(data.session);
        app.currentSessionId = data.session.id;
        this.renderSessionDropdown();
        app.uiManager.clearChatStream();
        app.conversation = [];
        app.uiManager.appendChatMessage('friday', 'Fresh session ready, Boss.');
        app.logEvent('New session created');
      }
    } catch (e) {
      console.warn('Create session failed:', e && e.message);
    }
  }

  async deleteCurrentSession() {
    const app = this.app;
    if (!app.currentSessionId) return;
    soundFX.playClick();
    try {
      await deleteSessionApi(app.currentSessionId);
      app.currentSessionId = null;
      await this.loadSessions();
      app.logEvent('Session deleted');
    } catch (e) {
      console.warn('Delete session failed:', e && e.message);
    }
  }

  async addAttachmentFile(file) {
    const app = this.app;
    if (!file || app.pendingAttachments.length >= MAX_ATTACHMENTS) return;
    if (file.type && file.type.startsWith('image/')) {
      if (file.size > MAX_IMAGE_BYTES) {
        app.uiManager.appendActionNote(`ATTACHMENT SKIPPED — ${file.name} exceeds 3.5 MB.`);
        return;
      }
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      app.pendingAttachments.push({ kind: 'image', name: file.name || 'pasted-image.png', dataUrl });
    } else {
      if (file.size > MAX_TEXT_FILE_BYTES) {
        app.uiManager.appendActionNote(`ATTACHMENT SKIPPED — ${file.name} exceeds 200 KB text limit.`);
        return;
      }
      const text = await file.text();
      app.pendingAttachments.push({ kind: 'text', name: file.name || 'file.txt', text });
    }
    this.renderAttachmentStrip();
    soundFX.playClick();
  }

  renderAttachmentStrip() {
    const app = this.app;
    if (!app.attachmentStrip) return;
    app.attachmentStrip.textContent = '';
    if (app.pendingAttachments.length === 0) {
      app.attachmentStrip.hidden = true;
      return;
    }
    app.attachmentStrip.hidden = false;
    app.pendingAttachments.forEach((att, idx) => {
      const chip = document.createElement('span');
      chip.className = 'attachment-chip';
      const lbl = document.createElement('span');
      lbl.textContent = `${att.kind === 'image' ? 'IMG' : 'FILE'} · ${att.name}`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.textContent = '×';
      rm.addEventListener('click', () => {
        app.pendingAttachments.splice(idx, 1);
        this.renderAttachmentStrip();
      });
      chip.appendChild(lbl);
      chip.appendChild(rm);
      app.attachmentStrip.appendChild(chip);
    });
  }
}
