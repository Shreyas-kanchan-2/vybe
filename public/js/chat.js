// chat.js — VYBE Client Logic
// ─────────────────────────────────────────────────────────────────────────────
// IMPORTANT: This file must have NO git conflict markers (<<<<<<<, =======,
// >>>>>>>). If you see those, the file has an unresolved merge conflict and
// will fail to parse entirely, breaking ALL functionality.
// ─────────────────────────────────────────────────────────────────────────────

const socket = io(window.location.origin);
let currentRoom = null;
let currentMode = null;
let currentMood = 'hype';
let isAnonymous = true;
let peer = null;
let typingTimer = null;

// ─── USERNAME — attach socket reference on connect ────────────────────────────
socket.on('connect', () => {
  VybeUsername.attachSocket(socket, currentMood);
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

document.getElementById('mood-grid').addEventListener('click', (e) => {
  const btn = e.target.closest('.mood-pill');
  if (!btn) return;
  document.querySelectorAll('.mood-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  currentMood = btn.dataset.mood;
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

document.getElementById('start-btn').addEventListener('click', () => {
  const activeMood = document.querySelector('.mood-pill.active').dataset.mood;
  const activeMode = document.querySelector('.mode-pill.active').dataset.mode;
  isAnonymous = document.getElementById('anon-toggle').checked;
  currentMood = activeMood;
  currentMode = activeMode;

  VybeUsername.requestUsername(currentMood);

  document.getElementById('search-emoji').textContent = moodEmojis[currentMood] || '🔥';
  document.getElementById('search-mood').textContent = currentMood;

  showScreen('searching-screen');
  socket.emit('find_match', { mood: currentMood, mode: currentMode, anonymous: isAnonymous });
});

document.getElementById('cancel-btn').addEventListener('click', () => {
  socket.emit('cancel_search');
  showScreen('setup-screen');
});

// ─── SOCKET EVENTS ───────────────────────────────────────────────────────────

socket.on('waiting', () => {
  console.log('Waiting for match...');
});

socket.on('search_cancelled', () => {
  showScreen('setup-screen');
});

socket.on('match_found', async ({ roomId, mood, mode, isInitiator, partnerAnonymous, yourUsername, partnerUsername }) => {
  currentRoom = roomId;
  currentMode = mode;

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
socket.on('receive_message', ({ id, message, anonymous, timestamp, replyTo }) => {
  addMessage(id, message, 'in', anonymous, timestamp, replyTo);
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
  renderStrangerUsername(null);
  cleanupPeer();
  currentRoom = null;
  addSystemMsg('They skipped 👀 Finding someone new...');
  startRematch();
});

socket.on('partner_disconnected', () => {
  renderStrangerUsername(null);
  cleanupPeer();
  currentRoom = null;
  addSystemMsg('They left. Finding someone new...');
  startRematch();
});

socket.on('skipped_ok', () => {
  // User pressed Next — overlay is already showing, just wait for match_found
  renderStrangerUsername(null);
  cleanupPeer();
  currentRoom = null;
});

socket.on('disconnect', () => {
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
document.getElementById('next-btn').addEventListener('click', () => {
  if (!currentRoom) {
    // Not in a room (e.g. after a partner disconnected and rematch is ongoing)
    // Just restart the search
    startRematch();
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
function startRematch() {
  // Stay on chat-screen — just show the searching overlay
  showScreen('chat-screen');
  showInlineSearching();
  // Re-use the current mood/mode — they haven't changed
  VybeUsername.requestUsername(currentMood);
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
function addMessage(id, text, direction, anonymous, timestamp, replyTo) {
  const area = document.getElementById('messages-area');
  const div = document.createElement('div');
  div.className = `msg ${direction}`;
  if (id) div.dataset.id = id;

  const time = new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  // ── Build quoted-reply block HTML ─────────────────────────────────────────
  let replyHtml = '';
  if (replyTo) {
    replyHtml = `
      <div class="msg-reply-box" data-reply-target="${escapeHtml(replyTo.id || '')}"
           title="Jump to original message">
        <div class="reply-sender">${escapeHtml(replyTo.sender)}</div>
        <div class="reply-text">${escapeHtml(replyTo.text)}</div>
      </div>
    `;
  }

  div.innerHTML = `
    <div class="msg-swipe-icon" aria-hidden="true">↩</div>
    <button class="msg-reply-btn" aria-label="Reply to message" title="Reply (R)">↩</button>
    <div class="msg-bubble">
      ${replyHtml}
      <span class="msg-text">${escapeHtml(text)}</span>
      <div class="msg-reactions" id="reactions-${id}"></div>
    </div>
    <div class="msg-time">${direction === 'in' ? (anonymous ? '👻' : '🙂') + ' ' : ''}${time}</div>
  `;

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
showScreen('setup-screen');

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
 * Reads the message text (from .msg-text span, not the whole bubble so quoted
 * reply content is excluded) and populates the reply-preview composer.
 */
function initiateReply(msgEl) {
  const id = msgEl.dataset.id;
  if (!id) return;

  const textEl = msgEl.querySelector('.msg-text');
  const text   = textEl ? textEl.textContent.trim() : '';
  if (!text) return;

  const sender = msgEl.classList.contains('out') ? 'You' : 'Stranger';

  currentReplyTo = { id, text, sender };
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
