// vhomie-chat.js — VYBE VHOMIES Private Chat Client
// Handles the private DM screen between VHOMIES with 24h disappearing messages

'use strict';

const VhomieChat = (() => {
  let _socket = null;
  let _myUserId = null;
  let _partnerUserId = null;
  let _partnerUsername = '';
  let _chatId = null;
  let _typingTimer = null;
  let _isTypingEmitted = false;
  let _expiryTimers = new Map(); // messageId → { intervalId, expiresAt }

  // ─── DOM references ────────────────────────────────────────────────────────
  let DOM = {};

  function _bindDom() {
    DOM = {
      screen:           document.getElementById('vhomie-chat-screen'),
      closeBtn:         document.getElementById('vhomie-chat-close'),
      partnerName:      document.getElementById('vhomie-chat-partner-name'),
      partnerStatus:    document.getElementById('vhomie-chat-partner-status'),
      partnerAvatar:    document.getElementById('vhomie-chat-avatar'),
      messagesArea:     document.getElementById('vhomie-messages-area'),
      input:            document.getElementById('vhomie-input'),
      sendBtn:          document.getElementById('vhomie-send-btn'),
      typingIndicator:  document.getElementById('vhomie-typing-indicator'),
      backBtn:          document.getElementById('vhomie-back-btn')
    };
  }

  // ─── INIT ─────────────────────────────────────────────────────────────────

  function init(socket, myUserId) {
    _socket = socket;
    _myUserId = myUserId;
    _bindDom();
    _bindSocketEvents();
    _bindUiEvents();

    // Listen for openVhomieChat events dispatched by social.js
    window.addEventListener('openVhomieChat', (e) => {
      openChat(e.detail.partnerUserId, e.detail.partnerUsername);
    });
  }

  // ─── OPEN CHAT ────────────────────────────────────────────────────────────

  function openChat(partnerUserId, partnerUsername) {
    _partnerUserId = partnerUserId;
    _partnerUsername = partnerUsername;

    if (DOM.partnerName) DOM.partnerName.textContent = partnerUsername;
    if (DOM.partnerStatus) DOM.partnerStatus.textContent = 'Loading...';
    if (DOM.partnerAvatar) DOM.partnerAvatar.textContent = (partnerUsername || 'V')[0].toUpperCase();
    if (DOM.messagesArea) DOM.messagesArea.innerHTML = '';

    // Show screen
    if (DOM.screen) {
      DOM.screen.classList.add('active');
      document.body.style.overflow = 'hidden';
    }

    // Request chat history from server
    _socket?.emit('open_vhomie_chat', { partnerUserId });
  }

  function closeChat() {
    if (!DOM.screen) return;
    DOM.screen.classList.remove('active');
    document.body.style.overflow = '';

    if (_chatId) {
      _socket?.emit('leave_vhomie_chat', { chatId: _chatId });
    }

    // Clear all expiry timers
    for (const [, timer] of _expiryTimers) clearInterval(timer.intervalId);
    _expiryTimers.clear();

    _chatId = null;
    _partnerUserId = null;
    _partnerUsername = '';
  }

  // ─── SOCKET EVENTS ────────────────────────────────────────────────────────

  function _bindSocketEvents() {
    _socket.on('vhomie_chat_history', ({ chatId, partnerUserId, partnerUsername, partnerOnline, messages }) => {
      _chatId = chatId;
      _partnerUserId = partnerUserId;
      _partnerUsername = partnerUsername;

      if (DOM.partnerName) DOM.partnerName.textContent = partnerUsername;
      if (DOM.partnerStatus) {
        DOM.partnerStatus.textContent = partnerOnline ? '🟢 Online' : '⚫ Offline';
        DOM.partnerStatus.className = 'vhomie-partner-status ' + (partnerOnline ? 'online' : 'offline');
      }
      if (DOM.partnerAvatar) DOM.partnerAvatar.textContent = (partnerUsername || 'V')[0].toUpperCase();

      // Render history
      if (DOM.messagesArea) {
        DOM.messagesArea.innerHTML = '';
        (messages || []).forEach(msg => _renderMessage(msg));
        _scrollToBottom();
      }
    });

    _socket.on('vhomie_receive_message', (msg) => {
      // Only process if this is the active chat
      if (!_chatId || msg.chatId !== _chatId) return;
      _renderMessage(msg);
      _scrollToBottom();

      // Auto-mark as viewed when chat is open
      if (!msg.isMine && !msg.viewedAt) {
        _socket?.emit('vhomie_message_viewed', {
          messageId: msg.id,
          senderId: msg.senderId
        });
      }
    });

    _socket.on('vhomie_message_expiry', ({ messageId, expiresAt }) => {
      _startExpiryTimer(messageId, expiresAt);
      // Update UI to show timer
      const msgEl = document.getElementById(`vhmsg-${messageId}`);
      if (msgEl) {
        let timerChip = msgEl.querySelector('.msg-expiry-chip');
        if (!timerChip) {
          timerChip = document.createElement('div');
          timerChip.className = 'msg-expiry-chip';
          msgEl.querySelector('.vhomie-msg-bubble')?.appendChild(timerChip);
        }
        _updateTimerChip(timerChip, expiresAt);
      }
    });

    _socket.on('vhomie_partner_typing', ({ isTyping }) => {
      if (DOM.typingIndicator) {
        DOM.typingIndicator.style.display = isTyping ? 'flex' : 'none';
      }
    });

    _socket.on('vhomie_online', ({ userId }) => {
      if (userId === _partnerUserId && DOM.partnerStatus) {
        DOM.partnerStatus.textContent = '🟢 Online';
        DOM.partnerStatus.className = 'vhomie-partner-status online';
      }
    });

    _socket.on('vhomie_offline', ({ userId, lastSeen }) => {
      if (userId === _partnerUserId && DOM.partnerStatus) {
        DOM.partnerStatus.textContent = '⚫ Offline';
        DOM.partnerStatus.className = 'vhomie-partner-status offline';
      }
    });

    _socket.on('vhomie_chat_opened', ({ byUserId, chatId }) => {
      // Partner opened the chat — show "Seen" indicator
      if (chatId === _chatId && byUserId === _partnerUserId) {
        const lastMyMsg = DOM.messagesArea?.querySelector('.vhomie-msg.mine:last-child');
        if (lastMyMsg) {
          let seenEl = lastMyMsg.querySelector('.seen-indicator');
          if (!seenEl) {
            seenEl = document.createElement('span');
            seenEl.className = 'seen-indicator';
            seenEl.textContent = '✓ Seen';
            lastMyMsg.appendChild(seenEl);
          }
        }
      }
    });
  }

  // ─── UI EVENTS ────────────────────────────────────────────────────────────

  function _bindUiEvents() {
    DOM.closeBtn?.addEventListener('click', closeChat);
    DOM.backBtn?.addEventListener('click', closeChat);

    DOM.input?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        _sendMessage();
      }
    });

    DOM.input?.addEventListener('input', () => {
      if (!_partnerUserId) return;
      if (!_isTypingEmitted) {
        _socket?.emit('vhomie_typing', { partnerUserId: _partnerUserId, isTyping: true });
        _isTypingEmitted = true;
      }
      clearTimeout(_typingTimer);
      _typingTimer = setTimeout(() => {
        _socket?.emit('vhomie_typing', { partnerUserId: _partnerUserId, isTyping: false });
        _isTypingEmitted = false;
      }, 1500);
    });

    DOM.sendBtn?.addEventListener('click', _sendMessage);
  }

  // ─── MESSAGING ────────────────────────────────────────────────────────────

  function _sendMessage() {
    const text = DOM.input?.value.trim();
    if (!text || !_partnerUserId) return;

    _socket?.emit('vhomie_message', {
      partnerUserId: _partnerUserId,
      content: text,
      messageType: 'text'
    });

    DOM.input.value = '';
    _socket?.emit('vhomie_typing', { partnerUserId: _partnerUserId, isTyping: false });
    _isTypingEmitted = false;
    clearTimeout(_typingTimer);
  }

  // ─── MESSAGE RENDERING ────────────────────────────────────────────────────

  function _renderMessage(msg) {
    if (!DOM.messagesArea) return;

    const isMine = msg.senderId === _myUserId || msg.isMine;
    const div = document.createElement('div');
    div.className = `vhomie-msg ${isMine ? 'mine' : 'theirs'}`;
    div.id = `vhmsg-${msg.id}`;

    const time = new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    // Check if viewed/expired
    const now = Date.now();
    const isExpired = msg.expiresAt && msg.expiresAt < now;

    let expiryHtml = '';
    if (msg.viewedAt && msg.expiresAt && !isExpired) {
      expiryHtml = `<div class="msg-expiry-chip" data-expires="${msg.expiresAt}">⏱ ${_formatCountdown(msg.expiresAt - now)}</div>`;
    }

    div.innerHTML = `
      <div class="vhomie-msg-bubble">
        <span class="vhomie-msg-text">${_escHtml(msg.content)}</span>
        ${expiryHtml}
      </div>
      <div class="vhomie-msg-meta">${time}${msg.viewedAt && isMine ? ' · Seen' : ''}</div>
    `;

    DOM.messagesArea.appendChild(div);

    // Start timer if already has expiry
    if (msg.viewedAt && msg.expiresAt && !isExpired) {
      _startExpiryTimer(msg.id, msg.expiresAt);
    }
  }

  // ─── 24-HOUR EXPIRY SYSTEM ────────────────────────────────────────────────

  function _startExpiryTimer(messageId, expiresAt) {
    // Clear existing timer for this message
    if (_expiryTimers.has(messageId)) {
      clearInterval(_expiryTimers.get(messageId).intervalId);
    }

    const intervalId = setInterval(() => {
      const now = Date.now();
      const remaining = expiresAt - now;

      if (remaining <= 0) {
        // Remove message from DOM
        clearInterval(intervalId);
        _expiryTimers.delete(messageId);
        const msgEl = document.getElementById(`vhmsg-${messageId}`);
        if (msgEl) {
          msgEl.style.opacity = '0';
          msgEl.style.transform = 'scale(0.9)';
          msgEl.style.transition = 'opacity 0.4s ease, transform 0.4s ease';
          setTimeout(() => msgEl.remove(), 400);
        }
        return;
      }

      // Update chip display
      const msgEl = document.getElementById(`vhmsg-${messageId}`);
      const chip = msgEl?.querySelector('.msg-expiry-chip');
      if (chip) _updateTimerChip(chip, expiresAt);

    }, 1000);

    _expiryTimers.set(messageId, { intervalId, expiresAt });
  }

  function _updateTimerChip(chip, expiresAt) {
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      chip.textContent = '⏱ Expired';
      chip.classList.add('expired');
      return;
    }
    chip.textContent = '⏱ ' + _formatCountdown(remaining);
    // Urgency styling
    if (remaining < 3600000) chip.classList.add('urgent');
    else chip.classList.remove('urgent');
  }

  function _formatCountdown(ms) {
    if (ms <= 0) return '0s';
    const h = Math.floor(ms / 3600000);
    const m = Math.floor((ms % 3600000) / 60000);
    const s = Math.floor((ms % 60000) / 1000);
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m ${s}s`;
    return `${s}s`;
  }

  // ─── HELPERS ──────────────────────────────────────────────────────────────

  function _scrollToBottom() {
    if (DOM.messagesArea) {
      DOM.messagesArea.scrollTop = DOM.messagesArea.scrollHeight;
    }
  }

  function _escHtml(str) {
    return String(str || '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' })[m]);
  }

  // ─── PUBLIC API ───────────────────────────────────────────────────────────

  return {
    init,
    openChat,
    closeChat
  };
})();
