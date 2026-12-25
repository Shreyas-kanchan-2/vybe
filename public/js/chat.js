// chat.js — VYBE Client Logic
// ─────────────────────────────────────────────────────────────────────────────
// IMPORTANT: This file must have NO git conflict markers (<<<<<<<, =======,
// >>>>>>>). If you see those, the file has an unresolved merge conflict and
// will fail to parse entirely, breaking ALL functionality.
// ─────────────────────────────────────────────────────────────────────────────

const socket = io((window.VYBE_CONFIG && window.VYBE_CONFIG.backendUrl) || window.location.origin, { transports: ['websocket', 'polling'], auth: { token: new URLSearchParams(window.location.search).get('guest') === '1' ? null : localStorage.getItem('vybe_access_token') } });
// Initialize Social modules
VybeSocial.init(socket);
VhomieChat.init(socket, VybeSocial.getUserId());

let currentRoom = null;
let currentMode = null;
let currentMood = 'hype';
let isAnonymous = true;
let peer = null;
let typingTimer = null;

// ─── USERNAME — attach socket reference on connect ────────────────────────────
socket.on('connect', () => {
  VybeUsername.attachSocket(socket, currentMood);
  // Re-register username immediately on connect/reconnect
  VybeUsername.requestUsername(currentMood);
});

socket.on('username_assigned', ({ username }) => {
  VybeUsername.onUsernameAssigned(username);
});

// ─── SCREEN MANAGEMENT ───────────────────────────────────────────────────────
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

// ─── SETUP SCREEN ────────────────────────────────────────────────────────────
const moodEmojis = {
  hype: '🔥', lowkey: '😶‍🌫️', deeptalk: '🧠',
  silly: '😂', '3amfeels': '🌙', boredaf: '🎮'
};

let searchStatusTimer = null;

function updateSearchStatusMessages() {
  stopSearchStatusTimer();
  const statusEl = document.getElementById('search-status');
  if (!statusEl) return;

  const safeMood = escapeHtml(currentMood);
  const messages = [
    `Looking for someone <span id="search-mood">${safeMood}</span> to chat with`,
    `Searching for active ${safeMood} strangers...`,
    `Expanding search to find available matches...`,
    `Almost there! Connecting you soon...`
  ];
  let idx = 0;
  statusEl.innerHTML = messages[0];

  function step() {
    searchStatusTimer = setTimeout(() => {
      idx = (idx + 1) % messages.length;
      if (statusEl) statusEl.innerHTML = messages[idx];
      const searchScreen = document.getElementById('searching-screen');
      if (searchScreen && searchScreen.classList.contains('active')) {
        step();
      }
    }, 3500);
  }
  step();
}

function stopSearchStatusTimer() {
  if (searchStatusTimer) {
    clearTimeout(searchStatusTimer);
    searchStatusTimer = null;
  }
}

document.getElementById('mood-grid').addEventListener('click', (e) => {
  const btn = e.target.closest('.mood-pill');
  if (!btn) return;
  document.querySelectorAll('.mood-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  currentMood = btn.dataset.mood;
  try { localStorage.setItem('vybe_selected_mood', currentMood); } catch(err){}
  VybeUsername.setMood(currentMood);
});

document.getElementById('mode-grid').addEventListener('click', (e) => {
  const btn = e.target.closest('.mode-pill');
  if (!btn) return;
  document.querySelectorAll('.mode-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  currentMode = btn.dataset.mode;
});

document.getElementById('anon-toggle').addEventListener('change', (e) => {
  isAnonymous = e.target.checked;
});

async function startMatchSearch() {
  const activeMood = document.querySelector('.mood-pill.active')?.dataset.mood || 'hype';
  const activeMode = document.querySelector('.mode-pill.active')?.dataset.mode || 'text';
  isAnonymous = document.getElementById('anon-toggle').checked;
  currentMood = activeMood;
  currentMode = activeMode;

  const emojiEl = document.getElementById('search-emoji');
  if (emojiEl) emojiEl.textContent = moodEmojis[currentMood] || '🔥';

  showScreen('searching-screen');
  updateSearchStatusMessages();

  const emitSearch = async () => {
    // Ensure username registration completes before emitting find_match
    await VybeUsername.requestUsername(currentMood);
    socket.emit('find_match', { mood: currentMood, mode: currentMode, anonymous: isAnonymous });
  };

  if (!socket.connected) {
    const statusEl = document.getElementById('search-status');
    if (statusEl) statusEl.innerHTML = `Connecting to server...`;
    socket.once('connect', emitSearch);
  } else {
    await emitSearch();
  }
}

document.getElementById('start-btn').addEventListener('click', startMatchSearch);

document.getElementById('cancel-btn').addEventListener('click', () => {
  stopSearchStatusTimer();
  socket.emit('cancel_search');
  showScreen('setup-screen');
});

// ─── SOCKET EVENTS ───────────────────────────────────────────────────────────

socket.on('waiting', () => {
  console.log('Waiting for match...');
});

socket.on('search_cancelled', () => {
  stopSearchStatusTimer();
  showScreen('setup-screen');
});

socket.on('match_found', async ({ roomId, mood, mode, isInitiator, partnerAnonymous, yourUsername, partnerUsername, partnerUserId }) => {
  stopSearchStatusTimer();
  currentRoom = roomId;
  currentMode = mode;
  VybeSocial.setPartnerUserId(partnerUserId);

  const myUserId = (window.VybeSocial && typeof window.VybeSocial.getUserId === 'function')
    ? window.VybeSocial.getUserId()
    : 'none';
  const socketId = socket ? socket.id : 'unknown';
  console.log(`[USERNAME RECEIVED] socket.id: ${socketId} | username: ${partnerUsername} (partner) | userId: ${partnerUserId || 'none'} | timestamp: ${new Date().toISOString()}`);

  // Hide inline searching overlay if it was showing (rematch flow)
  hideInlineSearching();

  // ── Render STRANGER's username next to the VYBE logo (left of topbar) ─────
  // Always resets first to clear stale names from previous sessions.
  renderStrangerUsername(partnerUsername);

  const modeEl = document.getElementById('mode-indicator');
  if (modeEl) {
    modeEl.textContent = mode === 'text' ? '💬 Text' : mode === 'voice' ? '🎙️ Voice' : '📹 Video';
  }

  document.getElementById('video-area').style.display = mode === 'video' ? 'block' : 'none';
  document.getElementById('voice-area').style.display = mode === 'voice' ? 'flex' : 'none';
  document.getElementById('chat-input-area').style.display = mode === 'text' ? 'block' : 'none';

  const msgArea = document.getElementById('messages-area');
  msgArea.innerHTML = '';
  addSystemMsg('You matched! Say something 👋');

  showScreen('chat-screen');

  if (mode === 'voice' || mode === 'video') {
    peer = new VybePeer(socket, roomId, mode);
    const ok = await peer.getMedia();
    if (!ok) {
      addSystemMsg('Could not access mic/camera. Switching to text mode.');
      document.getElementById('chat-input-area').style.display = 'block';
      return;
    }
    if (isInitiator) {
      await peer.createOffer();
    }
  }
});

// WebRTC signaling
socket.on('webrtc_offer', async ({ offer }) => {
  if (peer) await peer.handleOffer(offer);
});
socket.on('webrtc_answer', async ({ answer }) => {
  if (peer) await peer.handleAnswer(answer);
});
socket.on('webrtc_ice', async ({ candidate }) => {
  if (peer) await peer.handleIce(candidate);
});

// Receiving a message
socket.on('receive_message', ({ id, message, anonymous, timestamp, replyTo, media }) => {
  addMessage(id, message, 'in', anonymous, timestamp, replyTo, media);
});

// Media opened/seen tracker
socket.on('media_opened', ({ mediaId }) => {
  markMediaAsOpened(mediaId);
});

// Screenshot alert receiver
socket.on('media_screenshot', ({ mediaId }) => {
  addSystemMsg('🚨 Stranger took a screenshot of your media!');
});

// Typing indicator
socket.on('partner_typing', ({ isTyping }) => {
  document.getElementById('typing-indicator').style.display = isTyping ? 'flex' : 'none';
});

// Reactions
socket.on('receive_reaction', ({ messageId, emoji }) => {
  addReactionToMessage(messageId, emoji);
});

// Partner skipped or disconnected — auto-rematch in-place
socket.on('partner_skipped', () => {
  VybeSocial.clearPartnerUserId();
  renderStrangerUsername(null);
  cleanupPeer();
  currentRoom = null;
  addSystemMsg('They skipped 👀 Finding someone new...');
  startRematch();
});

socket.on('partner_disconnected', () => {
  VybeSocial.clearPartnerUserId();
  renderStrangerUsername(null);
  cleanupPeer();
  currentRoom = null;
  addSystemMsg('They left. Finding someone new...');
  startRematch();
});

socket.on('skipped_ok', () => {
  VybeSocial.clearPartnerUserId();
  // User pressed Next — overlay is already showing, just wait for match_found
  renderStrangerUsername(null);
  cleanupPeer();
  currentRoom = null;
});

socket.on('disconnect', () => {
  VybeSocial.clearPartnerUserId();
  renderStrangerUsername(null);
  hideInlineSearching();
  // Only show the disconnected screen for a true server/socket failure
  if (currentRoom || document.getElementById('chat-screen').classList.contains('active')) {
    handleDisconnect('Connection Lost', 'You were disconnected from the server. Check your connection.');
  } else {
    cleanupPeer();
    currentRoom = null;
    showScreen('setup-screen');
  }
});

// ─── CHAT INPUT ──────────────────────────────────────────────────────────────
const messageInput = document.getElementById('message-input');
let isTypingEmitted = false;

messageInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendMessage();
  }
});

messageInput.addEventListener('input', () => {
  if (!currentRoom) return;
  if (!isTypingEmitted) {
    socket.emit('typing', { roomId: currentRoom, isTyping: true });
    isTypingEmitted = true;
  }
  clearTimeout(typingTimer);
  typingTimer = setTimeout(() => {
    socket.emit('typing', { roomId: currentRoom, isTyping: false });
    isTypingEmitted = false;
  }, 1500);
});

document.getElementById('send-btn').addEventListener('click', sendMessage);

let currentReplyTo = null;

function sendMessage() {
  const input = document.getElementById('message-input');
  const msg = input.value.trim();
  if (!msg || !currentRoom) return;

  const id = Math.random().toString(36).substr(2, 9);
  socket.emit('send_message', {
    roomId: currentRoom,
    message: msg,
    anonymous: isAnonymous,
    id,
    replyTo: currentReplyTo
  });

  addMessage(id, msg, 'out', isAnonymous, Date.now(), currentReplyTo);
  input.value = '';
  cancelReply();
  socket.emit('typing', { roomId: currentRoom, isTyping: false });
  isTypingEmitted = false;
}

// ─── REACTIONS BAR ───────────────────────────────────────────────────────────
document.querySelectorAll('.reaction-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const emoji = btn.dataset.emoji;
    if (!currentRoom) return;
    socket.emit('send_reaction', { roomId: currentRoom, emoji });
    showFloatingReaction(emoji);
  });
});

function showFloatingReaction(emoji) {
  const el = document.getElementById('float-reaction');
  el.textContent = emoji;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 1500);
}

// ─── NEXT BUTTON (inline rematch) ───────────────────────────────────────────────────────────────
document.getElementById('next-btn').addEventListener('click', function () {
  const nextBtn = document.getElementById('next-btn');
  // Prevent spam clicks if searching is already active
  if (nextBtn.classList.contains('searching') || !currentRoom) {
    console.log('[Matchmaker Client] Click ignored: search is already in progress.');
    return;
  }

  socket.emit('skip'); // tell server to leave current room
  startRematch();      // show overlay + queue up find_match
});

// Cancel button inside the inline overlay
document.getElementById('chat-cancel-btn').addEventListener('click', () => {
  socket.emit('cancel_search');
  hideInlineSearching();
  showScreen('setup-screen');
});

// ─── VIDEO CONTROLS ──────────────────────────────────────────────────────────
document.getElementById('toggle-cam')?.addEventListener('click', function () {
  if (!peer) return;
  const on = peer.toggleCam();
  this.classList.toggle('off', !on);
  this.textContent = on ? '📷' : '🚫';
});

document.getElementById('toggle-mic')?.addEventListener('click', function () {
  if (!peer) return;
  const on = peer.toggleMic();
  this.classList.toggle('off', !on);
  this.textContent = on ? '🎙️' : '🔇';
});

document.getElementById('voice-toggle-mic')?.addEventListener('click', function () {
  if (!peer) return;
  const on = peer.toggleMic();
  this.classList.toggle('off', !on);
  this.textContent = on ? '🎙️' : '🔇';
});

// ─── DISCONNECTED SCREEN BUTTONS ──────────────────────────────────────────────────
document.getElementById('find-new-btn').addEventListener('click', () => {
  showScreen('setup-screen');
});

document.getElementById('go-home-btn').addEventListener('click', () => {
  window.location.href = '/';
});

// ─── INLINE SEARCHING OVERLAY HELPERS ─────────────────────────────────────────────

/**
 * showInlineSearching — reveals the blurred overlay on top of the chat screen
 * and puts the Next button into a pulsing “searching” visual state.
 */
function showInlineSearching() {
  const overlay = document.getElementById('chat-searching-overlay');
  const nextBtn = document.getElementById('next-btn');
  const emoji   = document.getElementById('chat-search-emoji');
  if (overlay) {
    // Mirror the current mood emoji inside the overlay pulse
    if (emoji) emoji.textContent = { hype:'🔥', lowkey:'😶‍🌫️', deeptalk:'🧠', silly:'😂', '3amfeels':'🌙', boredaf:'🎮' }[currentMood] || '🔥';
    overlay.style.display = 'flex';
  }
  if (nextBtn) nextBtn.classList.add('searching');
}

/**
 * hideInlineSearching — removes the overlay and resets the Next button.
 */
function hideInlineSearching() {
  const overlay = document.getElementById('chat-searching-overlay');
  const nextBtn = document.getElementById('next-btn');
  if (overlay) overlay.style.display = 'none';
  if (nextBtn) nextBtn.classList.remove('searching');
}

/**
 * startRematch — shows the inline searching state and immediately queues a
 * new find_match using the same mood/mode/anonymous settings.
 * Called when the user presses Next OR when the partner skips/disconnects.
 */
async function startRematch() {
  // Stay on chat-screen — just show the searching overlay
  showScreen('chat-screen');
  showInlineSearching();
  // Re-use the current mood/mode — they haven't changed
  await VybeUsername.requestUsername(currentMood);
  socket.emit('find_match', { mood: currentMood, mode: currentMode, anonymous: isAnonymous });
}

// ─── HELPERS ─────────────────────────────────────────────────────────────────

/**
 * renderStrangerUsername — updates the #stranger-username span in the topbar
 * (left side, next to the VYBE logo). Always clears first to prevent stale
 * names persisting across sessions (race-condition guard).
 * Falls back to 'Stranger' when no name is provided.
 * @param {string|null|undefined} name — the partner's username
 */
function renderStrangerUsername(name) {
  const el = document.getElementById('stranger-username');
  if (!el) return;
  // Force a DOM reset so the animation re-triggers on each new match
  el.textContent = '';
  // Use requestAnimationFrame to allow the reset to flush before re-setting
  requestAnimationFrame(() => {
    el.textContent = (name && name.trim()) ? name.trim() : 'Stranger';
    // Re-trigger the slide-in animation
    el.style.animation = 'none';
    void el.offsetWidth; // force reflow
    el.style.animation = '';
  });
}

/**
 * addMessage — renders a chat bubble into the messages area.
 * Attaches per-element listeners for:
 *   - quoted-reply click-to-scroll
 *   - desktop hover reply button
 * NOTE: Swipe gestures are handled via EVENT DELEGATION on messagesArea
 * (defined below), so NO per-message listeners are needed for swipe.
 */
function addMessage(id, text, direction, anonymous, timestamp, replyTo, media) {
  const area = document.getElementById('messages-area');
  const div = document.createElement('div');
  div.className = `msg ${direction} ${media ? 'has-media' : ''}`;
  if (id) div.dataset.id = id;

  const time = new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  // ── Build quoted-reply block HTML ─────────────────────────────────────────
  let replyHtml = '';
  if (replyTo) {
    // For media replies show a camera icon chip; for text show plain text
    const replyBodyHtml = replyTo.isMedia
      ? `<span class="reply-media-icon"><span class="rmi-emoji">📷</span>${escapeHtml(replyTo.text)}</span>`
      : escapeHtml(replyTo.text);

    replyHtml = `
      <div class="msg-reply-box" data-reply-target="${escapeHtml(replyTo.id || '')}"
           title="Jump to original message">
        <div class="reply-sender">${escapeHtml(replyTo.sender)}</div>
        <div class="reply-text">${replyBodyHtml}</div>
      </div>
    `;
  }

  let bubbleContent = '';
  if (media) {
    const isViewed = media.viewed || false;
    const isExpired = media.expired || false;
    
    if (media.viewOnce) {
      // ── VIEW ONCE MEDIA (WhatsApp Style) ──
      let stateClass = '';
      let statusText = '';
      let playIcon = '①';

      if (direction === 'out') {
        // SENDER: always show a non-clickable locked placeholder.
        // The sender must NEVER consume the view — only the recipient can open it.
        stateClass = 'sent-locked';
        statusText = 'View Once Sent';
        playIcon = '🔒';

        const mediaName = media.type === 'video' ? 'Video' : 'Photo';
        bubbleContent = `
          <div class="msg-bubble-media view-once-bubble sent-locked" id="media-bubble-${media.id}" data-media-id="${media.id}" data-media-type="${media.type}" data-view-once="true" data-direction="out">
            <div class="media-bubble-overlay">
              <div class="media-vo-content">
                <span class="media-vo-badge">${playIcon}</span>
                <div class="media-vo-info">
                  <span class="media-vo-title">${mediaName}</span>
                  <span class="media-vo-status" id="action-text-${media.id}">${statusText}</span>
                </div>
              </div>
            </div>
          </div>
        `;
      } else {
        // RECIPIENT: interactive bubble
        if (isViewed) {
          stateClass = 'viewed';
          statusText = 'Opened';
        } else if (isExpired) {
          stateClass = 'expired';
          statusText = 'Expired';
        } else {
          statusText = 'Tap to open';
        }

        const mediaName = media.type === 'video' ? 'Video' : 'Photo';
        const bgStyle = (!isViewed && !isExpired && media.thumbnailUrl) ? `style="background-image: url('${media.thumbnailUrl}')"` : '';

        bubbleContent = `
          <div class="msg-bubble-media view-once-bubble ${stateClass}" id="media-bubble-${media.id}" data-media-id="${media.id}" data-media-type="${media.type}" data-view-once="true" data-direction="in">
            ${!isViewed && !isExpired ? `<div class="media-background-blur" ${bgStyle}></div>` : ''}
            <div class="media-bubble-overlay">
              <div class="media-vo-content">
                <span class="media-vo-badge">${playIcon}</span>
                <div class="media-vo-info">
                  <span class="media-vo-title">${mediaName}</span>
                  <span class="media-vo-status" id="action-text-${media.id}">${statusText}</span>
                </div>
              </div>
            </div>
          </div>
        `;
      }
    } else {
      // ── NORMAL MEDIA (View Once OFF) ──
      const bgStyle = media.thumbnailUrl ? `style="background-image: url('${media.thumbnailUrl}')"` : '';
      const playBtn = media.type === 'video' ? '<div class="normal-media-play-overlay">▶</div>' : '';

      bubbleContent = `
        <div class="msg-bubble-media normal-media-bubble" id="media-bubble-${media.id}" data-media-id="${media.id}" data-media-type="${media.type}" data-view-once="false">
          <div class="media-normal-preview" ${bgStyle}>
            ${playBtn}
          </div>
        </div>
      `;
    }

    // Append caption text if present
    if (text && text.trim().length > 0) {
      bubbleContent += `<div class="msg-media-caption">${escapeHtml(text)}</div>`;
    }
  } else {
    bubbleContent = `
      ${replyHtml}
      <span class="msg-text">${escapeHtml(text)}</span>
    `;
  }

  div.innerHTML = `
    <div class="msg-swipe-icon" aria-hidden="true">↩</div>
    <button class="msg-reply-btn" aria-label="Reply to message" title="Reply (R)">↩</button>
    <div class="msg-bubble">
      ${bubbleContent}
      <div class="msg-reactions" id="reactions-${id}"></div>
    </div>
    <div class="msg-time">${direction === 'in' ? (anonymous ? '👻' : '🙂') + ' ' : ''}${time}</div>
  `;

  // ── Click handler for media bubble ────────────────────────────────────────
  if (media) {
    const mediaBubble = div.querySelector('.msg-bubble-media');
    if (mediaBubble) {
      mediaBubble.addEventListener('click', () => {
        const isVO = mediaBubble.getAttribute('data-view-once') === 'true';
        const bubbleDir = mediaBubble.getAttribute('data-direction') || direction;

        // Sender must NEVER open their own viewOnce media
        if (isVO && bubbleDir === 'out') return;

        if (isVO && (mediaBubble.classList.contains('viewed') || mediaBubble.classList.contains('expired'))) {
          return;
        }
        openMediaViewer(media.id, media.type, isVO, direction, text);
      });
    }
  }

  // ── Click-to-scroll on quoted reply block ─────────────────────────────────
  const replyBox = div.querySelector('.msg-reply-box');
  if (replyBox) {
    replyBox.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetId = replyBox.dataset.replyTarget;
      if (!targetId) return;
      const targetEl = area.querySelector(`[data-id="${targetId}"]`);
      if (!targetEl) return;
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // Flash neon highlight on the original message
      targetEl.classList.remove('msg-highlighted');
      void targetEl.offsetWidth; // force reflow to restart animation
      targetEl.classList.add('msg-highlighted');
      setTimeout(() => targetEl.classList.remove('msg-highlighted'), 1500);
    });
  }

  // ── Desktop hover reply button ────────────────────────────────────────────
  const replyBtn = div.querySelector('.msg-reply-btn');
  if (replyBtn) {
    replyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      initiateReply(div);
    });
  }

  area.appendChild(div);
  area.scrollTop = area.scrollHeight;
}

function addSystemMsg(text) {
  const area = document.getElementById('messages-area');
  const div = document.createElement('div');
  div.className = 'system-msg';
  div.textContent = text;
  area.appendChild(div);
  area.scrollTop = area.scrollHeight;
}

function handleDisconnect(title, sub) {
  cleanupPeer();
  currentRoom = null;
  document.getElementById('disc-title').textContent = title;
  document.getElementById('disc-sub').textContent = sub;
  showScreen('disconnected-screen');
}

function cleanupPeer() {
  if (peer) {
    peer.destroy();
    peer = null;
  }
  const rv = document.getElementById('remote-video');
  const lv = document.getElementById('local-video');
  if (rv) rv.srcObject = null;
  if (lv) lv.srcObject = null;
}

function escapeHtml(text) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  return text.replace(/[&<>"']/g, m => map[m]);
}

// Pause animations on inactive tab
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    document.body.classList.add('paused-animations');
  } else {
    document.body.classList.remove('paused-animations');
  }
});

// ─── INIT ────────────────────────────────────────────────────────────────────
function initSetupFromUrlAndStorage() {
  const urlParams = new URLSearchParams(window.location.search);
  let paramMood = urlParams.get('mood');
  if (!paramMood) {
    try { paramMood = localStorage.getItem('vybe_selected_mood'); } catch(err){}
  }
  const paramMode = urlParams.get('mode');
  const autoStart = urlParams.get('auto') === '1' || urlParams.get('auto') === 'true';

  if (paramMood) {
    const moodPill = document.querySelector(`.mood-pill[data-mood="${paramMood}"]`);
    if (moodPill) {
      document.querySelectorAll('.mood-pill').forEach(b => b.classList.remove('active'));
      moodPill.classList.add('active');
      currentMood = paramMood;
      VybeUsername.setMood(currentMood);
    }
  }

  if (paramMode) {
    const modePill = document.querySelector(`.mode-pill[data-mode="${paramMode}"]`);
    if (modePill) {
      document.querySelectorAll('.mode-pill').forEach(b => b.classList.remove('active'));
      modePill.classList.add('active');
      currentMode = paramMode;
    }
  }

  if (autoStart) {
    const cleanUrl = window.location.pathname;
    window.history.replaceState({}, document.title, cleanUrl);
    startMatchSearch();
  } else {
    showScreen('setup-screen');
  }
}

initSetupFromUrlAndStorage();

// ═════════════════════════════════════════════════════════════════════════════
//  SWIPE-TO-REPLY SYSTEM
//
//  Architecture: EVENT DELEGATION on messagesArea — all gestures are caught
//  on the container, not individual bubbles. This means dynamically added
//  messages get swipe support for FREE without re-attaching listeners.
//
//  Mobile (touch):
//    Uses native touchstart/touchmove/touchend.
//    touchmove is { passive: false } so we can call e.preventDefault()
//    when the user is swiping horizontally — this blocks page scroll,
//    which is REQUIRED for reliable swipe on iOS Safari and Android Chrome.
//    PointerEvents cannot block scroll without touch-action CSS changes that
//    would break vertical scrolling, so we use native touch here.
//
//  Desktop (mouse/trackpad):
//    Uses mousedown/mousemove/mouseup on messagesArea / window.
//    Works for both mouse drag and 2-finger trackpad horizontal swipe.
//
//  Shared constants:
//    SWIPE_THRESHOLD — px of horizontal travel to trigger reply
//    SWIPE_MAX       — px cap before elastic compression
//    ELASTICITY      — compression ratio beyond SWIPE_MAX
// ═════════════════════════════════════════════════════════════════════════════

const messagesArea = document.getElementById('messages-area');

const SWIPE_THRESHOLD = 60;   // px to trigger reply
const SWIPE_MAX       = 90;   // px before elastic compression kicks in
const ELASTICITY      = 0.35; // fraction of over-travel that's applied

// ─── TOUCH (Mobile / Tablet) ─────────────────────────────────────────────────
//
// Single touchstart also starts the long-press timer for reactions.
// If the user moves more than a few px, we cancel the long-press.

let touchStartX   = 0;
let touchStartY   = 0;
let swipeAxis     = null;   // 'h' | 'v' | null — locked on first significant move
let swipeMsgEl    = null;
let longPressTimer = null;

messagesArea.addEventListener('touchstart', e => {
  const msg = e.target.closest('.msg');
  if (!msg) return;

  touchStartX  = e.touches[0].clientX;
  touchStartY  = e.touches[0].clientY;
  swipeAxis    = null;
  swipeMsgEl   = msg;
  msg.style.transition = 'none';

  // Long-press → reaction menu (cancel if swipe detected in touchmove)
  longPressTimer = setTimeout(() => {
    swipeMsgEl = null; // abort swipe
    openReactionMenu(e.touches[0].clientX, e.touches[0].clientY, msg.dataset.id);
  }, 500);
}, { passive: true });

messagesArea.addEventListener('touchmove', e => {
  clearTimeout(longPressTimer);

  if (!swipeMsgEl) return;

  const dx = e.touches[0].clientX - touchStartX;
  const dy = e.touches[0].clientY - touchStartY;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  // Lock axis on first meaningful movement (>4px)
  if (!swipeAxis) {
    if (absDx > absDy + 4)      swipeAxis = 'h';
    else if (absDy > absDx + 4) swipeAxis = 'v';
    else return; // undecided — wait for more movement
  }

  // Vertical scroll wins — cancel swipe and restore bubble
  if (swipeAxis === 'v') {
    swipeMsgEl.style.transform = 'translateX(0)';
    swipeMsgEl.classList.remove('swiping');
    swipeMsgEl = null;
    return;
  }

  // ── Horizontal swipe ──
  // MUST call preventDefault() to stop the browser from scrolling the page.
  // This is why this listener is { passive: false }.
  e.preventDefault();

  const isOut = swipeMsgEl.classList.contains('out');
  // Incoming: swipe RIGHT (+dx). Outgoing: swipe LEFT (-dx).
  const signedDelta = isOut ? -dx : dx;

  if (signedDelta <= 0) {
    // Wrong direction — reset
    swipeMsgEl.style.transform = 'translateX(0)';
    swipeMsgEl.classList.remove('swiping');
    return;
  }

  // Elastic rubber-band
  const visual = signedDelta <= SWIPE_MAX
    ? signedDelta
    : SWIPE_MAX + (signedDelta - SWIPE_MAX) * ELASTICITY;
  const tx = isOut ? -visual : visual;

  swipeMsgEl.style.transform = `translateX(${tx}px)`;

  if (signedDelta >= 30)  swipeMsgEl.classList.add('swiping');
  else                    swipeMsgEl.classList.remove('swiping');

}, { passive: false }); // ← non-passive is REQUIRED for e.preventDefault()

messagesArea.addEventListener('touchend', e => {
  clearTimeout(longPressTimer);
  if (!swipeMsgEl) return;

  const dx = e.changedTouches[0].clientX - touchStartX;
  const isOut = swipeMsgEl.classList.contains('out');
  const signedDelta = isOut ? -dx : dx;

  // Animate spring-back
  swipeMsgEl.style.transition = 'transform 0.35s cubic-bezier(0.34,1.56,0.64,1)';
  swipeMsgEl.style.transform  = 'translateX(0)';
  swipeMsgEl.classList.remove('swiping');

  if (signedDelta >= SWIPE_THRESHOLD) {
    initiateReply(swipeMsgEl);
  }

  swipeMsgEl = null;
  swipeAxis  = null;
});

messagesArea.addEventListener('touchcancel', () => {
  clearTimeout(longPressTimer);
  if (!swipeMsgEl) return;
  swipeMsgEl.style.transition = 'transform 0.3s ease';
  swipeMsgEl.style.transform  = 'translateX(0)';
  swipeMsgEl.classList.remove('swiping');
  swipeMsgEl = null;
  swipeAxis  = null;
});

// ─── MOUSE (Desktop / Trackpad) ──────────────────────────────────────────────

let mouseDown   = false;
let mouseMsgEl  = null;
let mouseStartX = 0;

messagesArea.addEventListener('mousedown', e => {
  // Only primary button; ignore clicks on reply/reaction UI
  if (e.button !== 0) return;
  if (e.target.closest('.msg-reply-btn') || e.target.closest('.msg-reply-box')) return;

  const msg = e.target.closest('.msg');
  if (!msg) return;

  mouseDown   = true;
  mouseMsgEl  = msg;
  mouseStartX = e.clientX;
  msg.style.transition = 'none';
});

// mousemove on window so drag works even if pointer leaves the bubble
window.addEventListener('mousemove', e => {
  if (!mouseDown || !mouseMsgEl) return;

  const dx     = e.clientX - mouseStartX;
  const isOut  = mouseMsgEl.classList.contains('out');
  const signed = isOut ? -dx : dx;

  if (signed <= 0) {
    mouseMsgEl.style.transform = 'translateX(0)';
    mouseMsgEl.classList.remove('swiping');
    return;
  }

  const visual = signed <= SWIPE_MAX
    ? signed
    : SWIPE_MAX + (signed - SWIPE_MAX) * ELASTICITY;
  const tx = isOut ? -visual : visual;

  mouseMsgEl.style.transform = `translateX(${tx}px)`;

  if (signed >= 30)  mouseMsgEl.classList.add('swiping');
  else               mouseMsgEl.classList.remove('swiping');
});

window.addEventListener('mouseup', e => {
  if (!mouseDown || !mouseMsgEl) return;

  const dx     = e.clientX - mouseStartX;
  const isOut  = mouseMsgEl.classList.contains('out');
  const signed = isOut ? -dx : dx;

  mouseMsgEl.style.transition = 'transform 0.35s cubic-bezier(0.34,1.56,0.64,1)';
  mouseMsgEl.style.transform  = 'translateX(0)';
  mouseMsgEl.classList.remove('swiping');

  if (signed >= SWIPE_THRESHOLD) {
    initiateReply(mouseMsgEl);
  }

  mouseDown  = false;
  mouseMsgEl = null;
});

// ─── KEYBOARD SHORTCUT — 'R' to reply last hovered message ───────────────────
let lastHoveredMsg = null;

messagesArea.addEventListener('mouseover', e => {
  const msg = e.target.closest('.msg');
  if (msg) lastHoveredMsg = msg;
});

document.addEventListener('keydown', e => {
  if (e.key !== 'r' && e.key !== 'R') return;
  if (document.activeElement === messageInput) return; // typing — don't intercept
  if (!lastHoveredMsg) return;
  e.preventDefault();
  initiateReply(lastHoveredMsg);
  messageInput.focus();
});

// ─── REPLY COMPOSER ──────────────────────────────────────────────────────────

const replyPreview = document.getElementById('reply-preview');
const replySender  = document.getElementById('reply-preview-sender');
const replyText    = document.getElementById('reply-preview-text');
const replyCancel  = document.getElementById('reply-cancel-btn');

replyCancel.addEventListener('click', cancelReply);

/**
 * initiateReply(msgEl)
 * Reads the message text (or media label) from the bubble and populates
 * the reply-preview composer. Supports text messages AND media messages.
 */
function initiateReply(msgEl) {
  const id = msgEl.dataset.id;
  if (!id) return;

  const sender = msgEl.classList.contains('out') ? 'You' : 'Stranger';

  // ── Media message? ───────────────────────────────────────────────
  const mediaBubble = msgEl.querySelector('.msg-bubble-media');
  if (mediaBubble) {
    const isVO       = mediaBubble.getAttribute('data-view-once') === 'true';
    const mediaType  = mediaBubble.getAttribute('data-media-type') || 'image';
    const isViewed   = mediaBubble.classList.contains('viewed') ||
                       mediaBubble.classList.contains('expired') ||
                       mediaBubble.classList.contains('sent-locked');

    let label;
    if (isVO && isViewed) {
      label = 'View Once Photo';
    } else if (mediaType === 'video') {
      label = 'Video';
    } else {
      label = 'Photo';
    }

    currentReplyTo = { id, text: label, sender, isMedia: true };
    replySender.textContent = sender;
    // Show camera icon chip in the reply preview text slot
    replyText.innerHTML = `<span class="reply-media-icon"><span class="rmi-emoji">📷</span>${escapeHtml(label)}</span>`;

    replyPreview.style.animation = 'none';
    void replyPreview.offsetWidth;
    replyPreview.style.animation = '';
    replyPreview.style.display   = 'flex';
    messageInput.focus();
    return;
  }

  // ── Text message ─────────────────────────────────────────────────
  const textEl = msgEl.querySelector('.msg-text');
  const text   = textEl ? textEl.textContent.trim() : '';
  if (!text) return;

  currentReplyTo = { id, text, sender, isMedia: false };
  replySender.textContent = sender;
  replyText.textContent   = text;

  // Re-trigger slide-up animation each time
  replyPreview.style.animation = 'none';
  void replyPreview.offsetWidth;
  replyPreview.style.animation = '';
  replyPreview.style.display   = 'flex';
  messageInput.focus();
}

function cancelReply() {
  currentReplyTo = null;
  replyPreview.style.display = 'none';
}

// ═════════════════════════════════════════════════════════════════════════════
//  REACTIONS SYSTEM
// ═════════════════════════════════════════════════════════════════════════════

const reactionMenu      = document.getElementById('reaction-menu');
let   activeReactionMsgId = null;

// Desktop: right-click to open reaction menu
messagesArea.addEventListener('contextmenu', e => {
  const msg = e.target.closest('.msg');
  if (!msg) return;
  e.preventDefault();
  openReactionMenu(e.clientX, e.clientY, msg.dataset.id);
});

function openReactionMenu(x, y, msgId) {
  if (!msgId) return;
  activeReactionMsgId = msgId;
  reactionMenu.style.display = 'flex';
  const menuW = reactionMenu.offsetWidth  || 200;
  const menuH = reactionMenu.offsetHeight || 48;
  reactionMenu.style.left = `${Math.min(x, window.innerWidth  - menuW - 12)}px`;
  reactionMenu.style.top  = `${Math.max(y - menuH - 8, 60)}px`;
}

// Close reaction menu on click/tap outside
function closeReactionMenuOutside(e) {
  if (!e.target.closest('.reaction-menu') && reactionMenu.style.display === 'flex') {
    reactionMenu.style.display = 'none';
    activeReactionMsgId = null;
  }
}
document.addEventListener('click',      closeReactionMenuOutside);
document.addEventListener('touchstart', closeReactionMenuOutside, { passive: true });

// Emoji pick — supports click (desktop) and touchend (mobile, avoids ghost click)
function handleReactionPick(btn) {
  if (!activeReactionMsgId || !currentRoom) return;
  const emoji = btn.dataset.emoji;
  socket.emit('send_reaction', { roomId: currentRoom, messageId: activeReactionMsgId, emoji });
  addReactionToMessage(activeReactionMsgId, emoji);
  showFloatingReaction(emoji);
  reactionMenu.style.display = 'none';
  activeReactionMsgId = null;
}

document.querySelectorAll('.rm-btn').forEach(btn => {
  btn.addEventListener('click', () => handleReactionPick(btn));
  btn.addEventListener('touchend', e => {
    e.preventDefault(); // prevent ghost click re-closing menu
    handleReactionPick(btn);
  });
});

function addReactionToMessage(msgId, emoji) {
  if (!msgId) return;
  const container = document.getElementById(`reactions-${msgId}`);
  if (!container) return;

  const existing = Array.from(container.children).find(el => el.dataset.emoji === emoji);
  if (existing) {
    const span = existing.querySelector('span');
    span.textContent = (parseInt(span.textContent) || 1) + 1;
  } else {
    const badge = document.createElement('div');
    badge.className    = 'msg-reaction-badge';
    badge.dataset.emoji = emoji;
    badge.innerHTML    = `${emoji} <span>1</span>`;
    container.appendChild(badge);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
//  VIEW ONCE MEDIA SYSTEM
// ═════════════════════════════════════════════════════════════════════════════

const attachBtn = document.getElementById('attach-btn');
const mediaFileInput = document.getElementById('media-file-input');
const mediaPreviewModal = document.getElementById('media-preview-modal');
const previewPlaceholder = document.getElementById('preview-placeholder');
const closePreviewBtn = document.getElementById('close-preview-btn');
const sendMediaConfirmBtn = document.getElementById('send-media-confirm-btn');
const mediaViewOnceToggle = document.getElementById('media-view-once-toggle');
const mediaCaptionInput = document.getElementById('media-caption-input');
const mediaUploadProgress = document.getElementById('media-upload-progress');
const progressBarFill = document.getElementById('progress-bar-fill');
const progressText = document.getElementById('progress-text');

const mediaViewerOverlay = document.getElementById('media-viewer-overlay');
const viewerTitle = document.getElementById('viewer-title');
const viewerSenderName = document.getElementById('viewer-sender-name');
const mediaViewerBody = document.getElementById('media-viewer-body');
const viewerSpinner = document.getElementById('viewer-spinner');
const reportMediaFlagBtn = document.getElementById('report-media-flag-btn');
const screenshotWarning = document.getElementById('screenshot-warning');
const warningDismissBtn = document.getElementById('warning-dismiss-btn');
const viewerCloseBtn = document.getElementById('viewer-close-btn');
const viewerCaptionText = document.getElementById('viewer-caption-text');

let selectedFile = null;
let selectedFileType = null;
let generatedThumbnailBlob = null;
let isViewOnceEnabled = false;

let activeViewMediaId = null;
let activeViewMediaUrl = null;
let activeViewDirection = 'in';
let isViewingActive = false;
let mediaToReport = null;

// 1. Generate client-side thumbnail to save server resource and speed up NSFW checks
async function generateThumbnail(file, type) {
  return new Promise((resolve) => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = 150;
    canvas.height = 150;

    if (type === 'image') {
      const img = new Image();
      img.onload = () => {
        const scale = Math.max(canvas.width / img.width, canvas.height / img.height);
        const x = (canvas.width / 2) - (img.width / 2) * scale;
        const y = (canvas.height / 2) - (img.height / 2) * scale;
        ctx.drawImage(img, x, y, img.width * scale, img.height * scale);
        
        canvas.toBlob((blob) => {
          resolve(blob);
        }, 'image/jpeg', 0.7);
      };
      img.onerror = () => resolve(null);
      img.src = URL.createObjectURL(file);
    } else if (type === 'video') {
      const video = document.createElement('video');
      video.autoplay = false;
      video.muted = true;
      video.playsInline = true;
      
      video.onloadeddata = () => {
        // Seek to 1s (or mid-duration) to grab a representative frame
        video.currentTime = Math.min(1.0, video.duration / 2);
      };
      
      video.onseeked = () => {
        try {
          const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
          const x = (canvas.width / 2) - (video.videoWidth / 2) * scale;
          const y = (canvas.height / 2) - (video.videoHeight / 2) * scale;
          ctx.drawImage(video, x, y, video.videoWidth * scale, video.videoHeight * scale);
          
          canvas.toBlob((blob) => {
            resolve(blob);
            URL.revokeObjectURL(video.src);
          }, 'image/jpeg', 0.7);
        } catch (e) {
          resolve(null);
        }
      };
      video.onerror = () => resolve(null);
      video.src = URL.createObjectURL(file);
      video.load();
    } else {
      resolve(null);
    }
  });
}

// 2. Setup attachment triggers
async function handleFileSelected(file) {
  if (!file) return;

  // File limit: 10MB
  if (file.size > 10 * 1024 * 1024) {
    addSystemMsg('File size exceeds the 10MB security limit!');
    if (mediaFileInput) mediaFileInput.value = '';
    return;
  }

  selectedFile = file;
  selectedFileType = file.type.startsWith('video/') ? 'video' : 'image';

  // Open upload settings modal
  previewPlaceholder.innerHTML = '<div class="media-loading-spinner"></div>';
  mediaPreviewModal.style.display = 'flex';
  sendMediaConfirmBtn.disabled = true;

  // Build local thumbnail
  generatedThumbnailBlob = await generateThumbnail(file, selectedFileType);

  // Show preview
  previewPlaceholder.innerHTML = '';
  const localUrl = URL.createObjectURL(file);
  if (selectedFileType === 'image') {
    const img = document.createElement('img');
    img.src = localUrl;
    previewPlaceholder.appendChild(img);
  } else {
    const video = document.createElement('video');
    video.src = localUrl;
    video.controls = true;
    video.muted = true;
    video.playsInline = true;
    previewPlaceholder.appendChild(video);
  }

  sendMediaConfirmBtn.disabled = false;
}

if (attachBtn) {
  attachBtn.addEventListener('click', () => {
    if (!currentRoom) {
      addSystemMsg('You must match with someone to share media!');
      return;
    }
    mediaFileInput.click();
  });
}

if (mediaFileInput) {
  mediaFileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    await handleFileSelected(file);
  });
}

if (closePreviewBtn) {
  closePreviewBtn.addEventListener('click', () => {
    mediaPreviewModal.style.display = 'none';
    mediaFileInput.value = '';
    selectedFile = null;
    generatedThumbnailBlob = null;
    isViewOnceEnabled = false;
    if (mediaViewOnceToggle) mediaViewOnceToggle.classList.remove('active');
    if (mediaCaptionInput) mediaCaptionInput.value = '';
  });
}

if (mediaViewOnceToggle) {
  if (!mediaViewOnceToggle.dataset.bound) {
    mediaViewOnceToggle.dataset.bound = 'true';
    mediaViewOnceToggle.addEventListener('click', () => {
      isViewOnceEnabled = !isViewOnceEnabled;
      if (isViewOnceEnabled) {
        mediaViewOnceToggle.classList.add('active');
      } else {
        mediaViewOnceToggle.classList.remove('active');
      }
    });
  }
}

// 3. Confirm media transmission
if (sendMediaConfirmBtn) {
  sendMediaConfirmBtn.addEventListener('click', async () => {
    if (!selectedFile || !currentRoom) return;

    sendMediaConfirmBtn.disabled = true;
    mediaUploadProgress.style.display = 'block';
    progressBarFill.style.width = '0%';
    progressText.textContent = 'Encrypting & uploading...';

    const formData = new FormData();
    formData.append('media', selectedFile);
    if (generatedThumbnailBlob) {
      formData.append('thumbnail', generatedThumbnailBlob, 'thumbnail.jpg');
    }
    formData.append('viewOnce', isViewOnceEnabled);
    formData.append('senderSocketId', socket.id);
    formData.append('roomId', currentRoom);

    const xhr = new XMLHttpRequest();
    xhr.open('POST', vybeApiUrl('/api/media/upload'), true);

    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) {
        const pct = Math.round((e.loaded / e.total) * 100);
        progressBarFill.style.width = pct + '%';
        progressText.textContent = `Uploading... ${pct}%`;
      }
    };

    xhr.onload = () => {
      if (xhr.status === 200) {
        const response = JSON.parse(xhr.responseText);
        
        mediaPreviewModal.style.display = 'none';
        mediaFileInput.value = '';
        selectedFile = null;
        generatedThumbnailBlob = null;
        mediaUploadProgress.style.display = 'none';
        
        const caption = mediaCaptionInput ? mediaCaptionInput.value.trim() : '';
        isViewOnceEnabled = false;
        if (mediaViewOnceToggle) mediaViewOnceToggle.classList.remove('active');
        if (mediaCaptionInput) mediaCaptionInput.value = '';

        // Emit over sockets
        sendMediaMessage({
          mediaId: response.mediaId,
          type: selectedFileType,
          viewOnce: response.viewOnce,
          nsfw: response.nsfw,
          thumbnailUrl: response.thumbnailUrl ? vybeApiUrl(response.thumbnailUrl) : response.thumbnailUrl,
          caption: caption
        });
      } else {
        let errText = 'Upload rejected.';
        try {
          const resp = JSON.parse(xhr.responseText);
          if (resp.error) errText = resp.error;
        } catch (err) {}
        addSystemMsg(`⚠️ ${errText}`);
        sendMediaConfirmBtn.disabled = false;
        mediaUploadProgress.style.display = 'none';
      }
    };

    xhr.onerror = () => {
      addSystemMsg('⚠️ Upload failed. Connection error.');
      sendMediaConfirmBtn.disabled = false;
      mediaUploadProgress.style.display = 'none';
    };

    xhr.send(formData);
  });
}

function sendMediaMessage(mediaData) {
  const id = Math.random().toString(36).substr(2, 9);
  const isAnonymous = !document.getElementById('profile-toggle')?.checked;

  socket.emit('send_message', {
    roomId: currentRoom,
    message: mediaData.caption || '',
    anonymous: isAnonymous,
    id,
    media: {
      id: mediaData.mediaId,
      type: mediaData.type,
      viewOnce: mediaData.viewOnce,
      nsfw: mediaData.nsfw,
      thumbnailUrl: mediaData.thumbnailUrl
    }
  });

  addMessage(id, mediaData.caption || '', 'out', isAnonymous, Date.now(), null, {
    id: mediaData.mediaId,
    type: mediaData.type,
    viewOnce: mediaData.viewOnce,
    nsfw: mediaData.nsfw,
    thumbnailUrl: mediaData.thumbnailUrl
  });
}

// 4. Open fullscreen viewer
function openMediaViewer(mediaId, type, viewOnce, direction, caption) {
  if (isViewingActive) return;
  isViewingActive = true;
  activeViewMediaId = mediaId;
  activeViewDirection = direction;

  // Flush legacy displays
  const existingMedia = mediaViewerBody.querySelector('img, video');
  if (existingMedia) existingMedia.remove();

  screenshotWarning.style.display = 'none';
  mediaViewerBody.classList.remove('blurred');
  viewerSpinner.style.display = 'block';
  mediaViewerOverlay.style.display = 'flex';

  viewerTitle.textContent = type === 'video' ? 'Video' : 'Photo';
  viewerSenderName.textContent = direction === 'in' ? 'Stranger' : 'You';

  if (viewerCaptionText) {
    if (caption && caption.trim().length > 0) {
      viewerCaptionText.style.display = 'block';
      viewerCaptionText.textContent = caption;
    } else {
      viewerCaptionText.style.display = 'none';
      viewerCaptionText.textContent = '';
    }
  }

  // Fetch as Blob, passing socket.id so the server can verify the requester is the recipient
  fetch(vybeApiUrl(`/api/media/view/${mediaId}?sid=${encodeURIComponent(socket.id)}`))
    .then(async (res) => {
      if (!res.ok) {
        // Parse JSON error from server if available
        let errCode = null;
        try { const body = await res.json(); errCode = body.error; } catch (_) {}

        if (res.status === 403 && errCode === 'sender_blocked') {
          // Sender tried to open their own viewOnce — show informational message
          closeMediaViewer();
          addSystemMsg('🔒 You sent this as View Once — only the recipient can open it.');
          return;
        }
        if (res.status === 410 || errCode === 'already_viewed') {
          closeMediaViewer();
          markMediaAsOpened(mediaId);
          addSystemMsg('👁 This photo has already been opened.');
          return;
        }
        throw new Error('Media unavailable.');
      }
      return res.blob();
    })
    .then((blob) => {
      viewerSpinner.style.display = 'none';
      const objUrl = URL.createObjectURL(blob);
      activeViewMediaUrl = objUrl;

      let mediaEl;
      if (type === 'video') {
        mediaEl = document.createElement('video');
        mediaEl.src = objUrl;
        mediaEl.muted = false;
        mediaEl.playsInline = true;
        mediaEl.autoplay = true;
        mediaEl.controls = !viewOnce; // hide controls on view-once to prevent downloads/seek manipulation
        if (viewOnce) {
          mediaEl.addEventListener('ended', () => {
            closeMediaViewer();
          });
        }
      } else {
        mediaEl = document.createElement('img');
        mediaEl.src = objUrl;
      }

      // Security blockings
      mediaEl.addEventListener('contextmenu', e => e.preventDefault());
      mediaEl.addEventListener('dragstart', e => e.preventDefault());
      if (viewOnce) {
        mediaEl.style.pointerEvents = 'none';
      }

      mediaViewerBody.appendChild(mediaEl);

      if (viewOnce && direction === 'in') {
        socket.emit('media_opened', { roomId: currentRoom, mediaId });
        markMediaAsOpened(mediaId);
      }
    })
    .catch((err) => {
      addSystemMsg('⚠️ Media unavailable.');
      closeMediaViewer();
    });
}

// Bind close button
if (viewerCloseBtn) {
  viewerCloseBtn.addEventListener('click', closeMediaViewer);
}

// Swipe down to close on mobile
let viewerTouchStartY = 0;
mediaViewerOverlay.addEventListener('touchstart', (e) => {
  viewerTouchStartY = e.touches[0].clientY;
}, { passive: true });

mediaViewerOverlay.addEventListener('touchend', (e) => {
  const deltaY = e.changedTouches[0].clientY - viewerTouchStartY;
  if (deltaY > 85) { // swiped down by 85px
    closeMediaViewer();
  }
}, { passive: true });

// Tap outside media to close
mediaViewerOverlay.addEventListener('click', (e) => {
  if (
    e.target.closest('#viewer-close-btn') || 
    e.target.closest('#report-media-flag-btn') || 
    e.target.closest('.screenshot-warning') || 
    e.target.closest('img') || 
    e.target.closest('video')
  ) {
    return;
  }
  closeMediaViewer();
});

function closeMediaViewer() {
  if (!isViewingActive) return;
  isViewingActive = false;

  const video = mediaViewerBody.querySelector('video');
  if (video) video.pause();

  if (activeViewMediaUrl) {
    URL.revokeObjectURL(activeViewMediaUrl);
    activeViewMediaUrl = null;
  }

  mediaViewerOverlay.style.display = 'none';

  // Flush media elements
  const existingMedia = mediaViewerBody.querySelector('img, video');
  if (existingMedia) existingMedia.remove();

  if (activeViewMediaId) {
    // If it was viewOnce, make sure to mark viewed locally
    const bubble = document.getElementById(`media-bubble-${activeViewMediaId}`);
    if (bubble && bubble.getAttribute('data-view-once') === 'true') {
      markMediaAsOpened(activeViewMediaId);
    }
    activeViewMediaId = null;
  }
}

function markMediaAsOpened(mediaId) {
  const bubble = document.getElementById(`media-bubble-${mediaId}`);
  if (!bubble) return;

  bubble.classList.add('viewed');
  const actionText = document.getElementById(`action-text-${mediaId}`);
  if (actionText) actionText.textContent = 'Opened';

  // Remove blur background element so it looks blank/empty
  const blurBg = bubble.querySelector('.media-background-blur');
  if (blurBg) blurBg.remove();

  // Strip click listener by cloning bubble
  const cloned = bubble.cloneNode(true);
  bubble.parentNode.replaceChild(cloned, bubble);
}

// 5. Threat Defense: Screenshot detection via blurring and OS hooks
window.addEventListener('blur', () => {
  if (isViewingActive && activeViewMediaUrl && activeViewDirection === 'in') {
    handleScreenshotViolation();
  }
});

document.addEventListener('keydown', (e) => {
  if (!isViewingActive) return;

  const isMacScreenshot = e.metaKey && e.shiftKey && ['3', '4', '5'].includes(e.key);
  const isWinScreenshot = e.key === 'PrintScreen' || e.keyCode === 44;

  if (isWinScreenshot || isMacScreenshot) {
    e.preventDefault();
    handleScreenshotViolation();
  }
});

function handleScreenshotViolation() {
  if (!isViewingActive || !activeViewMediaId) return;

  mediaViewerBody.classList.add('blurred');
  screenshotWarning.style.display = 'flex';

  if (activeViewDirection === 'in') {
    socket.emit('media_screenshot', { roomId: currentRoom, mediaId: activeViewMediaId });
  }
}

if (warningDismissBtn) {
  warningDismissBtn.addEventListener('click', () => {
    closeMediaViewer();
  });
}

// 6. Abuse reporting controls
if (reportMediaFlagBtn) {
  reportMediaFlagBtn.addEventListener('click', () => {
    if (!activeViewMediaId) return;
    mediaToReport = activeViewMediaId;
    mediaViewerBody.classList.add('blurred');
    document.getElementById('abuse-report-modal').style.display = 'flex';
  });
}

const closeReportBtn = document.getElementById('close-report-btn');
if (closeReportBtn) {
  closeReportBtn.addEventListener('click', () => {
    document.getElementById('abuse-report-modal').style.display = 'none';
    mediaToReport = null;
  });
}

const submitReportBtn = document.getElementById('submit-report-btn');
if (submitReportBtn) {
  submitReportBtn.addEventListener('click', () => {
    if (!mediaToReport) return;

    const checked = document.querySelector('input[name="report-reason"]:checked');
    const reason = checked ? checked.value : 'nsfw';

    fetch(vybeApiUrl('/api/media/report'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        mediaId: mediaToReport,
        reason: `Reported for: ${reason}`
      })
    })
    .then(res => res.json())
    .then(data => {
      addSystemMsg('🚩 Media reported successfully. Thank you.');
      document.getElementById('abuse-report-modal').style.display = 'none';
      closeMediaViewer();
    })
    .catch(err => {
      addSystemMsg('⚠️ Failed to submit report.');
    });
  });
}

// ─── VISUAL VIEWPORT KEYBOARD FIX (WhatsApp Style) ───
if (window.visualViewport) {
  const resizeHandler = () => {
    const vh = window.visualViewport.height;
    // Set the body height to match the visual viewport height exactly
    document.body.style.bottom = 'auto';
    document.body.style.height = `${vh}px`;
    
    // On iOS, if offsetTop is greater than 0 (due to focus scroll), we align the body top
    document.body.style.top = `${window.visualViewport.offsetTop}px`;

    // Automatically scroll active chat messages to bottom on keyboard resize
    const chatScreen = document.getElementById('chat-screen');
    const messagesArea = document.getElementById('messages-area');
    const vhMessagesArea = document.getElementById('vhomie-messages-area');
    if (messagesArea && chatScreen && chatScreen.classList.contains('active')) {
      messagesArea.scrollTop = messagesArea.scrollHeight;
    }
    
    // Automatically scroll private chat messages to bottom on keyboard resize
    if (vhMessagesArea && document.getElementById('vhomie-chat-screen').classList.contains('active')) {
      vhMessagesArea.scrollTop = vhMessagesArea.scrollHeight;
    }
  };

  window.visualViewport.addEventListener('resize', resizeHandler);
  window.visualViewport.addEventListener('scroll', resizeHandler);
  
  // Run once on load to establish correct boundaries
  window.addEventListener('load', resizeHandler);
}

// Lock window scroll to (0,0) to prevent layout viewport jumps
window.addEventListener('scroll', () => {
  if (window.scrollX !== 0 || window.scrollY !== 0) {
    window.scrollTo(0, 0);
  }
});

