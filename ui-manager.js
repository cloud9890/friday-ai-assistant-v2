/* ==========================================================================
   F.R.I.D.A.Y. // UI MANAGER — chat stream + markdown + voice status rendering
   ========================================================================== */

import { renderMarkdown } from './js/markdown.js';

export class UIManager {
  constructor() {
    this.chatStream = document.getElementById('chatStream');
    this.voicePulsar = document.getElementById('voicePulsar');
    this.reactorState = document.getElementById('reactorState');
    this.voiceBannerText = document.getElementById('voiceBannerText');
  }

  clearChatStream() {
    if (this.chatStream) this.chatStream.textContent = '';
  }

  appendChatMessage(author, text, { attachments = null, timestamp = null } = {}) {
    if (!this.chatStream) return;
    const msgDiv = document.createElement('div');
    msgDiv.className = `chat-msg msg-${author}`;

    const authorDiv = document.createElement('div');
    authorDiv.className = 'msg-author';
    authorDiv.textContent = author === 'friday' ? 'F.R.I.D.A.Y.' : 'YOU (BOSS)';

    const contentDiv = document.createElement('div');
    contentDiv.className = 'msg-content';
    if (author === 'friday') {
      renderMarkdown(contentDiv, text);
    } else {
      contentDiv.textContent = text;
    }

    if (Array.isArray(attachments) && attachments.length > 0) {
      const attRow = document.createElement('div');
      attRow.className = 'msg-attachments';
      for (const att of attachments) {
        const badge = document.createElement('span');
        badge.className = 'msg-att-chip';
        badge.textContent = `${att.kind === 'image' ? 'IMG' : 'FILE'}: ${att.name}`;
        attRow.appendChild(badge);
      }
      contentDiv.appendChild(attRow);
    }

    const timeDiv = document.createElement('div');
    timeDiv.className = 'msg-time';
    timeDiv.textContent = timestamp
      ? new Date(timestamp).toLocaleTimeString()
      : new Date().toLocaleTimeString();

    msgDiv.appendChild(authorDiv);
    msgDiv.appendChild(contentDiv);
    msgDiv.appendChild(timeDiv);

    this.chatStream.appendChild(msgDiv);
    this.chatStream.scrollTop = this.chatStream.scrollHeight;
  }

  showThinkingIndicator() {
    if (!this.chatStream) return null;
    const id = `thinking_${crypto.randomUUID()}`;
    const msgDiv = document.createElement('div');
    msgDiv.className = 'chat-msg msg-friday thinking';
    msgDiv.id = id;

    const authorDiv = document.createElement('div');
    authorDiv.className = 'msg-author';
    authorDiv.textContent = 'F.R.I.D.A.Y.';

    const contentDiv = document.createElement('div');
    contentDiv.className = 'msg-content';
    contentDiv.innerHTML = '<span>Processing</span><span class="thinking-dots"><span></span><span></span><span></span></span>';

    const timeDiv = document.createElement('div');
    timeDiv.className = 'msg-time';
    timeDiv.textContent = 'THINKING...';

    msgDiv.appendChild(authorDiv);
    msgDiv.appendChild(contentDiv);
    msgDiv.appendChild(timeDiv);

    this.chatStream.appendChild(msgDiv);
    this.chatStream.scrollTop = this.chatStream.scrollHeight;
    return id;
  }

  updateStreamingIndicator(id, partialText) {
    const bubble = document.getElementById(id);
    const contentEl = bubble && bubble.querySelector('.msg-content');
    if (!contentEl) return;
    renderMarkdown(contentEl, partialText || '');
    if (this.chatStream) this.chatStream.scrollTop = this.chatStream.scrollHeight;
  }

  resolveThinkingIndicator(id, finalResponse) {
    const thinkingEl = document.getElementById(id);
    if (thinkingEl) {
      thinkingEl.className = 'chat-msg msg-friday';
      const contentEl = thinkingEl.querySelector('.msg-content');
      if (contentEl) renderMarkdown(contentEl, finalResponse);
      const timeEl = thinkingEl.querySelector('.msg-time');
      if (timeEl) timeEl.textContent = new Date().toLocaleTimeString();
      if (this.chatStream) this.chatStream.scrollTop = this.chatStream.scrollHeight;
    } else {
      this.appendChatMessage('friday', finalResponse);
    }
  }

  /** Small system-style note describing an action the agent took or blocked. */
  appendActionNote(text) {
    if (!this.chatStream) return;
    const msgDiv = document.createElement('div');
    msgDiv.className = 'chat-msg msg-action';

    const contentDiv = document.createElement('div');
    contentDiv.className = 'msg-content';
    contentDiv.textContent = text;

    msgDiv.appendChild(contentDiv);
    this.chatStream.appendChild(msgDiv);
    this.chatStream.scrollTop = this.chatStream.scrollHeight;
  }

  /**
   * Renders a destructive-action confirmation with Confirm / Cancel buttons.
   */
  appendConfirmation(description, onConfirm, onCancel) {
    if (!this.chatStream) return;
    const msgDiv = document.createElement('div');
    msgDiv.className = 'chat-msg msg-confirm';

    const contentDiv = document.createElement('div');
    contentDiv.className = 'msg-content';
    contentDiv.textContent = description;

    const btnRow = document.createElement('div');
    btnRow.className = 'confirm-row';

    const yes = document.createElement('button');
    yes.className = 'confirm-btn confirm-yes';
    yes.textContent = 'CONFIRM';

    const no = document.createElement('button');
    no.className = 'confirm-btn confirm-no';
    no.textContent = 'CANCEL';

    const settle = (chosen, other, handler) => {
      chosen.classList.add('chosen');
      chosen.disabled = true;
      other.disabled = true;
      msgDiv.classList.add('settled');
      handler();
    };
    yes.addEventListener('click', () => settle(yes, no, onConfirm));
    no.addEventListener('click', () => settle(no, yes, onCancel));

    btnRow.appendChild(yes);
    btnRow.appendChild(no);
    msgDiv.appendChild(contentDiv);
    msgDiv.appendChild(btnRow);
    this.chatStream.appendChild(msgDiv);
    this.chatStream.scrollTop = this.chatStream.scrollHeight;
  }

  updateVoiceUIStatus(status) {
    const panel = document.querySelector('.center-panel');
    if (panel) {
      const stateMap = {
        ambient: 'ambient', standby: 'ambient', awaiting: 'listening',
        awake: 'listening', ptt: 'listening', thinking: 'thinking',
        speaking: 'speaking', denied: 'denied', muted: 'ambient',
        unsupported: 'ambient'
      };
      panel.dataset.voiceState = stateMap[status] || 'ambient';
    }

    if (this.voicePulsar) {
      const cls = (status === 'awaiting' || status === 'ptt') ? 'listening' : status;
      this.voicePulsar.className = 'voice-indicator-pulsar ' + cls;
    }

    if (status === 'ambient') {
      if (this.reactorState) this.reactorState.textContent = 'STANDBY';
      if (this.voiceBannerText) this.voiceBannerText.textContent = "Wake word active — say 'Friday' or hold Ctrl+Space to talk, Boss.";
    } else if (status === 'muted') {
      if (this.reactorState) this.reactorState.textContent = 'MIC MUTED';
      if (this.voiceBannerText) this.voiceBannerText.textContent = 'Wake-word mic muted — hold Ctrl+Space for Push-to-Talk or type below.';
    } else if (status === 'ptt') {
      if (this.reactorState) this.reactorState.textContent = 'PUSH-TO-TALK';
      if (this.voiceBannerText) this.voiceBannerText.textContent = 'Push-to-Talk active — speak directly, release to send.';
    } else if (status === 'awaiting' || status === 'awake') {
      if (this.reactorState) this.reactorState.textContent = 'LISTENING';
      if (this.voiceBannerText) this.voiceBannerText.textContent = 'Awake. Speak your command, Boss.';
    } else if (status === 'thinking') {
      if (this.reactorState) this.reactorState.textContent = 'PROCESSING';
      if (this.voiceBannerText) this.voiceBannerText.textContent = 'Processing your request...';
    } else if (status === 'speaking') {
      if (this.reactorState) this.reactorState.textContent = 'RESPONDING';
      if (this.voiceBannerText) this.voiceBannerText.textContent = 'F.R.I.D.A.Y. responding...';
    } else if (status === 'denied') {
      if (this.reactorState) this.reactorState.textContent = 'MIC BLOCKED';
      if (this.voiceBannerText) this.voiceBannerText.textContent = 'Microphone blocked. Allow mic access in the browser to use voice control.';
    } else if (status === 'unsupported') {
      if (this.reactorState) this.reactorState.textContent = 'VOICE N/A';
      if (this.voiceBannerText) this.voiceBannerText.textContent = 'Speech recognition unavailable. Type your commands below.';
    } else {
      if (this.reactorState) this.reactorState.textContent = 'STANDBY';
      if (this.voiceBannerText) this.voiceBannerText.textContent = "Say 'Friday', hold Ctrl+Space, or type below.";
    }
  }
}
