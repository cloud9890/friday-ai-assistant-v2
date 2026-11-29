/* ==========================================================================
   F.R.I.D.A.Y. // DIRECTIVES MANAGER — server-backed tactical task log
   Synced with /api/directives so both the HUD and the agent's
   manage_directives skill share one source of truth. Automatically migrates
   any legacy localStorage directives on first load.
   ========================================================================== */

import { soundFX } from '../sound-fx.js';
import {
  fetchDirectivesApi,
  addDirectiveApi,
  toggleDirectiveApi,
  deleteDirectiveApi,
  importDirectivesApi
} from './ai-client.js';

const LEGACY_STORAGE_KEY = 'friday.directives';
const MIGRATED_FLAG = 'friday.directives.migrated';

export class DirectiveManager {
  constructor(app) {
    this.app = app;
  }

  async loadPersistentData() {
    try {
      // One-time migration of legacy localStorage entries into server store
      if (!localStorage.getItem(MIGRATED_FLAG)) {
        const raw = localStorage.getItem(LEGACY_STORAGE_KEY);
        if (raw) {
          const legacy = JSON.parse(raw);
          if (Array.isArray(legacy) && legacy.length > 0) {
            await importDirectivesApi(legacy);
          }
        }
        localStorage.setItem(MIGRATED_FLAG, '1');
      }
      await this.refresh();
    } catch (e) {
      console.warn('Directives load failed:', e && e.message);
      this.renderDirectives();
    }
  }

  async refresh() {
    try {
      const data = await fetchDirectivesApi();
      this.app.directives = Array.isArray(data.directives) ? data.directives : [];
      this.renderDirectives();
    } catch (e) { /* keep existing list on transient error */ }
  }

  async addDirectiveFromInput() {
    const text = this.app.directiveInput.value.trim();
    if (!text) return;
    this.app.directiveInput.value = '';
    await this.addDirective(text);
    soundFX.playSuccess();
  }

  async addDirective(text) {
    try {
      const data = await addDirectiveApi(text);
      if (data.directive) {
        this.app.directives.unshift(data.directive);
        this.renderDirectives();
      } else {
        await this.refresh();
      }
    } catch (e) {
      console.warn('Failed to add directive:', e && e.message);
    }
  }

  async deleteDirective(id) {
    soundFX.playClick();
    try {
      await deleteDirectiveApi(id);
      this.app.directives = this.app.directives.filter(d => d.id !== id);
      this.renderDirectives();
    } catch (e) {
      console.warn('Failed to delete directive:', e && e.message);
    }
  }

  async toggleDirective(id) {
    soundFX.playClick();
    try {
      const data = await toggleDirectiveApi(id);
      const idx = this.app.directives.findIndex(d => d.id === id);
      if (idx !== -1 && data.directive) {
        this.app.directives[idx] = data.directive;
      } else {
        await this.refresh();
        return;
      }
      this.renderDirectives();
    } catch (e) {
      console.warn('Failed to toggle directive:', e && e.message);
    }
  }

  renderDirectives() {
    if (!this.app.directiveList) return;
    this.app.directiveList.innerHTML = '';
    const activeCount = this.app.directives.filter(d => !d.done && !d.completed).length;
    if (this.app.directiveCount) this.app.directiveCount.textContent = `${activeCount} ACTIVE`;

    if (this.app.directives.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'directive-item empty';
      empty.textContent = 'No directives logged.';
      this.app.directiveList.appendChild(empty);
      return;
    }

    this.app.directives.forEach(d => {
      const isDone = Boolean(d.done || d.completed);
      const li = document.createElement('li');
      li.className = `directive-item ${isDone ? 'completed' : ''}`;

      const span = document.createElement('span');
      span.textContent = d.text;
      span.style.cursor = 'pointer';
      span.addEventListener('click', () => this.toggleDirective(d.id));

      const delBtn = document.createElement('button');
      delBtn.className = 'directive-del';
      delBtn.innerHTML = '&times;';
      delBtn.title = 'Delete directive';
      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.deleteDirective(d.id);
      });

      li.appendChild(span);
      li.appendChild(delBtn);
      this.app.directiveList.appendChild(li);
    });
  }
}
