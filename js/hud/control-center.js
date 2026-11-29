/* ==========================================================================
   F.R.I.D.A.Y. // HUD — CONTROL CENTER DRAWER CONTROLLER
   Manages the Runtime Settings tab, MCP Servers tab, and Soft-Trash recovery
   tab inside the Control Center modal.
   ========================================================================== */

import { soundFX } from '../sound-fx.js';
import {
  checkHealth,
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
} from '../ai-client.js';

export class ControlCenterController {
  constructor(app) {
    this.app = app;
  }

  bindEvents() {
    const app = this.app;
    app.btnOpenSettings?.addEventListener('click', () => this.open());
    app.btnCloseSettings?.addEventListener('click', () => app.settingsOverlay?.classList.remove('active'));
    app.settingsOverlay?.addEventListener('click', (e) => {
      if (e.target === app.settingsOverlay) app.settingsOverlay.classList.remove('active');
    });
    app.settingsTabs?.querySelectorAll('.settings-tab').forEach((tab) => {
      tab.addEventListener('click', () => this.switchTab(tab.getAttribute('data-tab')));
    });
    app.btnSaveSettings?.addEventListener('click', () => this.handleSaveSettings());
    app.btnAddMcpServer?.addEventListener('click', () => this.handleAddMcpServer());
    app.btnEmptyTrash?.addEventListener('click', () => this.handleEmptyTrash());
  }

  async open(tab = 'settings') {
    soundFX.playClick();
    this.app.settingsOverlay?.classList.add('active');
    await this.switchTab(tab);
  }

  async switchTab(tab) {
    this.app.settingsTabs?.querySelectorAll('.settings-tab').forEach(b => {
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
    const app = this.app;
    try {
      const { settings } = await fetchSettingsApi();
      if (app.setProvider) app.setProvider.value = settings.primaryProvider || 'openrouter';
      if (app.setOpenRouterModel) app.setOpenRouterModel.value = settings.openrouterModel || '';
      if (app.setGroqModel) app.setGroqModel.value = settings.groqModel || '';
      if (app.setOllamaUrl) app.setOllamaUrl.value = settings.ollamaUrl || '';
      if (app.setOllamaModel) app.setOllamaModel.value = settings.ollamaModel || '';
      if (app.setVoiceId) app.setVoiceId.value = settings.elevenlabsVoiceId || '';
      if (app.settingsSaveMsg) app.settingsSaveMsg.textContent = '';
    } catch (e) {
      if (app.settingsSaveMsg) app.settingsSaveMsg.textContent = `Load error: ${e.message}`;
    }
  }

  async handleSaveSettings() {
    const app = this.app;
    soundFX.playClick();
    try {
      await saveSettingsApi({
        primaryProvider: app.setProvider?.value,
        openrouterModel: app.setOpenRouterModel?.value.trim(),
        groqModel: app.setGroqModel?.value.trim(),
        ollamaUrl: app.setOllamaUrl?.value.trim(),
        ollamaModel: app.setOllamaModel?.value.trim(),
        elevenlabsVoiceId: app.setVoiceId?.value.trim()
      });
      if (app.settingsSaveMsg) app.settingsSaveMsg.textContent = 'Saved and applied live.';
      const health = await checkHealth();
      app.handleLinkHealth(health);
      app.logEvent('Runtime settings updated');
    } catch (e) {
      if (app.settingsSaveMsg) app.settingsSaveMsg.textContent = `Save failed: ${e.message}`;
    }
  }

  async loadMcpList() {
    const app = this.app;
    if (!app.mcpServerList) return;
    try {
      const { servers } = await fetchMcpServersApi();
      app.mcpServerList.textContent = '';
      if (!servers || servers.length === 0) {
        const li = document.createElement('li');
        li.className = 'settings-list-item empty';
        li.textContent = 'No MCP servers configured yet.';
        app.mcpServerList.appendChild(li);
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
            if (app.mcpMsg) app.mcpMsg.textContent = e.message;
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
        app.mcpServerList.appendChild(li);
      }
    } catch (e) {
      if (app.mcpMsg) app.mcpMsg.textContent = e.message;
    }
  }

  async handleAddMcpServer() {
    const app = this.app;
    soundFX.playClick();
    const name = (app.mcpName?.value || '').trim();
    const command = (app.mcpCommand?.value || '').trim();
    const args = (app.mcpArgs?.value || '').trim().split(/\s+/).filter(Boolean);
    const readOnly = Boolean(app.mcpReadOnly?.checked);
    if (!name || !command) {
      if (app.mcpMsg) app.mcpMsg.textContent = 'Name and command are required.';
      return;
    }
    try {
      const res = await addMcpServerApi({ id: name, name, command, args, readOnly, enabled: true });
      app.mcpName.value = '';
      app.mcpCommand.value = '';
      app.mcpArgs.value = '';
      if (app.mcpMsg) {
        app.mcpMsg.textContent = res.connect?.ok
          ? `Connected (${res.connect.tools?.length || 0} tools loaded).`
          : `Saved (${res.connect?.error || 'offline'}).`;
      }
      this.loadMcpList();
    } catch (e) {
      if (app.mcpMsg) app.mcpMsg.textContent = `Error: ${e.message}`;
    }
  }

  async loadTrashList() {
    const app = this.app;
    if (!app.trashList) return;
    try {
      const { items } = await fetchTrashApi();
      app.trashList.textContent = '';
      if (!items || items.length === 0) {
        const li = document.createElement('li');
        li.className = 'settings-list-item empty';
        li.textContent = 'Soft-trash is empty.';
        app.trashList.appendChild(li);
        return;
      }
      for (const item of items) {
        const li = document.createElement('li');
        li.className = 'settings-list-item';

        const info = document.createElement('div');
        info.className = 's-item-info';
        const kindLabel = item.isDirectory ? 'folder' : 'file';
        const tsLabel = item.trashedAt ? new Date(item.trashedAt).toLocaleString() : 'recently';
        const title = document.createElement('strong');
        title.textContent = `${item.name} (${kindLabel})`;
        const meta = document.createElement('span');
        meta.textContent = `${item.originalPath} · deleted ${tsLabel}`;
        info.appendChild(title);
        info.appendChild(meta);

        const restoreBtn = document.createElement('button');
        restoreBtn.className = 'mini-hud-btn';
        restoreBtn.textContent = 'RESTORE';
        restoreBtn.addEventListener('click', async () => {
          soundFX.playClick();
          await restoreTrashApi(item.id);
          app.logEvent(`Restored ${item.name}`);
          this.loadTrashList();
        });

        li.appendChild(info);
        li.appendChild(restoreBtn);
        app.trashList.appendChild(li);
      }
    } catch { /* ignore */ }
  }

  async handleEmptyTrash() {
    if (!window.confirm('Permanently erase all items in F.R.I.D.A.Y. soft-trash? This cannot be undone.')) return;
    soundFX.playClick();
    await emptyTrashApi();
    this.app.logEvent('Soft-trash emptied');
    this.loadTrashList();
  }
}
