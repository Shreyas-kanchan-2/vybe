// chat.js — VYBE Client Logic

const socket = io(window.location.origin);
let currentRoom = null;
let currentMode = null;
let currentMood = 'hype';
let isAnonymous = true;
let peer = null;
let typingTimer = null;

// ─── USERNAME — attach socket reference on connect (no registration yet) ──────
socket.on('connect', () => {
  VybeUsername.attachSocket(socket, currentMood);
});

// Server confirms a username was assigned — store it silently (no UI yet)
socket.on('username_assigned', ({ username }) => {
  VybeUsername.onUsernameAssigned(username);
});

// ─── SCREEN MANAGEMENT ────────────────────────────────────────────
function showScreen(id) {
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(id).classList.add('active');
}

// ─── SETUP SCREEN ─────────────────────────────────────────────────
const moodEmojis = {
  hype: '🔥', lowkey: '😶‍🌫️', deeptalk: '🧠',
  silly: '😂', '3amfeels': '🌙', boredaf: '🎮'
};

// Mood selection
document.getElementById('mood-grid').addEventListener('click', (e) => {
  const btn = e.target.closest('.mood-pill');
  if (!btn) return;
  document.querySelectorAll('.mood-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  currentMood = btn.dataset.mood;
  VybeUsername.setMood(currentMood);
});

// Mode selection
document.getElementById('mode-grid').addEventListener('click', (e) => {
  const btn = e.target.closest('.mode-pill');
  if (!btn) return;
  document.querySelectorAll('.mode-pill').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  currentMode = btn.dataset.mode;
});

// Anonymous toggle
document.getElementById('anon-toggle').addEventListener('change', (e) => {
  isAnonymous = e.target.checked;
});

// Start button — register username NOW (first meaningful trigger)
document.getElementById('start-btn').addEventListener('click', () => {
  const activeMood = document.querySelector('.mood-pill.active').dataset.mood;
  const activeMode = document.querySelector('.mode-pill.active').dataset.mode;
  isAnonymous = document.getElementById('anon-toggle').checked;
  currentMood = activeMood;
  currentMode = activeMode;

  // Request username from server at this point (lazy, deferred from page load)
  VybeUsername.requestUsername(currentMood);

  // Update searching screen
  document.getElementById('search-emoji').textContent = moodEmojis[currentMood] || '🔥';
  document.getElementById('search-mood').textContent = currentMood;

  showScreen('searching-screen');
  socket.emit('find_match', { mood: currentMood, mode: currentMode, anonymous: isAnonymous });
});

// Cancel search
document.getElementById('cancel-btn').addEventListener('click', () => {
  socket.emit('cancel_search');
  showScreen('setup-screen');
});

// ─── SOCKET EVENTS ────────────────────────────────────────────────

socket.on('waiting', () => {
  console.log('Waiting for match...');
});

socket.on('search_cancelled', () => {
  showScreen('setup-screen');
});

socket.on('match_found', async ({ roomId, mood, mode, isInitiator, partnerAnonymous, yourUsername }) => {
  currentRoom = roomId;
  currentMode = mode;

  // Render own username in the chat topbar (first time it appears in the UI)
  VybeUsername.renderMyUsername(yourUsername);

  // Update mode indicator badge
  const modeEl = document.getElementById('mode-indicator');
  if (modeEl) {
    modeEl.textContent = mode === 'text' ? '💬 Text' : mode === 'voice' ? '🎙️ Voice' : '📹 Video';
  }

  // Show correct media area
  document.getElementById('video-area').style.display = mode === 'video' ? 'block' : 'none';
  document.getElementById('voice-area').style.display = mode === 'voice' ? 'flex' : 'none';
  document.getElementById('chat-input-area').style.display = mode === 'text' ? 'block' : 'none';

  // Clear messages and add welcome
  const msgArea = document.getElementById('messages-area');
  msgArea.innerHTML = '';
  addSystemMsg('You matched! Say something 👋');

  showScreen('chat-screen');

  // WebRTC for voice/video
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

// Partner skipped or disconnected
socket.on('partner_skipped', () => {
  handleDisconnect('They skipped', 'Time to find someone new 👀');
});

socket.on('partner_disconnected', () => {
  handleDisconnect('They left the chat', 'The stranger has disconnected.');
});

socket.on('skipped_ok', () => {
  cleanupPeer();
  currentRoom = null;
  showScreen('setup-screen');
});

// Handle server/network disconnect (especially for mobile silent drops)
socket.on('disconnect', () => {
  if (currentRoom) {
    handleDisconnect('Connection Lost', 'You were disconnected from the server.');
  } else {
    cleanupPeer();
    currentRoom = null;
    showScreen('setup-screen');
  }
});

// ─── CHAT INPUT ───────────────────────────────────────────────────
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

// ─── REACTIONS ────────────────────────────────────────────────────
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
  void el.offsetWidth; // reflow
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 1500);
}

// ─── SKIP BUTTON ──────────────────────────────────────────────────
document.getElementById('skip-btn').addEventListener('click', () => {
  if (!currentRoom) return;
  socket.emit('skip');
  cleanupPeer();
});

// ─── VIDEO CONTROLS ───────────────────────────────────────────────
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

// ─── DISCONNECTED SCREEN ──────────────────────────────────────────
document.getElementById('find-new-btn').addEventListener('click', () => {
  showScreen('setup-screen');
});

document.getElementById('go-home-btn').addEventListener('click', () => {
  window.location.href = '/';
});

// ─── HELPERS ──────────────────────────────────────────────────────
function addMessage(id, text, direction, anonymous, timestamp, replyTo) {
  const area = document.getElementById('messages-area');
  const div = document.createElement('div');
  div.className = `msg ${direction}`;
  if (id) div.dataset.id = id;

  const time = new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  // ── Build quoted-reply block HTML ──────────────────────────────────────
  let replyHtml = '';
  if (replyTo) {
    // Store replyToId as data attribute for click-to-scroll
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

  // ── Click-to-scroll on quoted reply block ───────────────────────────────
  const replyBox = div.querySelector('.msg-reply-box');
  if (replyBox) {
    replyBox.addEventListener('click', (e) => {
      e.stopPropagation();
      const targetId = replyBox.dataset.replyTarget;
      if (!targetId) return;
      const targetEl = area.querySelector(`[data-id="${targetId}"]`);
      if (!targetEl) return;
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      // Flash highlight on the original message
      targetEl.classList.remove('msg-highlighted');
      void targetEl.offsetWidth; // reflow to restart animation
      targetEl.classList.add('msg-highlighted');
      setTimeout(() => targetEl.classList.remove('msg-highlighted'), 1500);
    });
  }

  // ── Desktop hover reply button click ────────────────────────────────────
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

// ─── INIT ─────────────────────────────────────────────────────────
showScreen('setup-screen');

// ─── SWIPE-TO-REPLY SYSTEM ────────────────────────────────────────────────────
const messagesArea = document.getElementById('messages-area');
//

// Uses PointerEvents for unified touch + mouse support.
// Strategy:
//   - incoming (.msg.in)  → swipe RIGHT  (+x)
//   - outgoing (.msg.out) → swipe LEFT   (-x)
// Threshold: 60px to trigger reply. Elastic rubber-band beyond 80px.
// On touch: if vertical delta > horizontal, hand back to scroll.

/** Config */
const REPLY_THRESHOLD     = 60;   // px to trigger reply
const DRAG_MAX            = 90;   // px maximum drag before elastic pull-back
const DRAG_ELASTICITY     = 0.35; // how much drag beyond max compresses
const VERTICAL_LOCK_ANGLE = 35;   // degrees; if mostly vertical, cancel swipe

/** State */
let swipeState = null; // { el, startX, startY, locked, direction, triggered }
let lastHoveredMsg = null; // for keyboard shortcut

// Track last hovered msg for the 'R' key shortcut
messagesArea.addEventListener('mouseover', (e) => {
  const msg = e.target.closest('.msg');
  if (msg) lastHoveredMsg = msg;
});

// ── Pointer down ─────────────────────────────────────────────────────────────
messagesArea.addEventListener('pointerdown', (e) => {
  const msg = e.target.closest('.msg');
  // Ignore if clicking the reply button or quoted block
  if (!msg || e.target.closest('.msg-reply-btn') || e.target.closest('.msg-reply-box')) return;
  // Only left button / primary touch
  if (e.button !== undefined && e.button !== 0) return;

  const isOut = msg.classList.contains('out');

  swipeState = {
    el: msg,
    startX: e.clientX,
    startY: e.clientY,
    locked: null,       // 'horizontal' | 'vertical' | null (undecided)
    direction: isOut ? -1 : 1, // +1 = must swipe right, -1 = must swipe left
    triggered: false,
  };

  msg.setPointerCapture(e.pointerId);
  msg.style.transition = 'none';
  msg.classList.remove('is-returning', 'swipe-active', 'swipe-triggered');
}, { passive: true });

// ── Pointer move ─────────────────────────────────────────────────────────────
messagesArea.addEventListener('pointermove', (e) => {
  if (!swipeState) return;
  const { el, startX, startY, direction } = swipeState;

  const dx = e.clientX - startX;
  const dy = e.clientY - startY;
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);

  // Determine axis lock once we have enough movement
  if (swipeState.locked === null && (absDx > 5 || absDy > 5)) {
    const angleDeg = Math.atan2(absDy, absDx) * (180 / Math.PI);
    swipeState.locked = angleDeg > VERTICAL_LOCK_ANGLE ? 'vertical' : 'horizontal';
  }

  // If locked to vertical scrolling, bail out
  if (swipeState.locked === 'vertical') {
    resetSwipe(false);
    return;
  }

  // Only act if moving in the correct direction
  const signedDelta = dx * direction; // positive = correct direction
  if (signedDelta <= 0) {
    // Moving wrong way — snap back silently
    el.style.transform = 'translateX(0)';
    el.classList.remove('swipe-active', 'swipe-triggered');
    return;
  }

  // Elastic rubber-band: full movement up to DRAG_MAX, compressed beyond
  let visualDelta;
  if (signedDelta <= DRAG_MAX) {
    visualDelta = signedDelta;
  } else {
    const overshoot = signedDelta - DRAG_MAX;
    visualDelta = DRAG_MAX + overshoot * DRAG_ELASTICITY;
  }
  const translateX = visualDelta * direction;

  el.style.transform = `translateX(${translateX}px)`;

  // Activate swipe-icon at 30px
  if (signedDelta >= 30) {
    el.classList.add('swipe-active');
  } else {
    el.classList.remove('swipe-active', 'swipe-triggered');
  }

  // Mark as triggered at threshold for visual feedback
  if (signedDelta >= REPLY_THRESHOLD && !swipeState.triggered) {
    swipeState.triggered = true;
    el.classList.add('swipe-triggered');
    // Subtle haptic feedback on devices that support it
    if (navigator.vibrate) navigator.vibrate(10);
  } else if (signedDelta < REPLY_THRESHOLD && swipeState.triggered) {
    swipeState.triggered = false;
    el.classList.remove('swipe-triggered');
  }
}, { passive: true });

// ── Pointer up / cancel ───────────────────────────────────────────────────────
function onPointerEnd(e) {
  if (!swipeState) return;
  const { el, startX, direction, triggered } = swipeState;

  const dx = e.clientX - startX;
  const signedDelta = dx * direction;

  // Spring back with CSS transition
  el.classList.add('is-returning');
  el.classList.remove('is-dragging', 'swipe-active', 'swipe-triggered');
  el.style.transform = 'translateX(0)';

  if (triggered || signedDelta >= REPLY_THRESHOLD) {
    initiateReply(el);
  }

  swipeState = null;
}

messagesArea.addEventListener('pointerup',     onPointerEnd);
messagesArea.addEventListener('pointercancel', (e) => resetSwipe(true));

function resetSwipe(animate) {
  if (!swipeState) return;
  const { el } = swipeState;
  if (animate) {
    el.classList.add('is-returning');
  }
  el.classList.remove('is-dragging', 'swipe-active', 'swipe-triggered');
  el.style.transform = 'translateX(0)';
  swipeState = null;
}

// Clean up transition class after animation
messagesArea.addEventListener('transitionend', (e) => {
  if (e.target.classList && e.target.classList.contains('msg')) {
    e.target.classList.remove('is-returning');
  }
});

// ── 'R' Keyboard shortcut (desktop) ──────────────────────────────────────────
document.addEventListener('keydown', (e) => {
  // Only trigger when not typing in the input box
  if (e.key === 'r' || e.key === 'R') {
    if (document.activeElement === document.getElementById('message-input')) return;
    if (!lastHoveredMsg) return;
    e.preventDefault();
    initiateReply(lastHoveredMsg);
    document.getElementById('message-input').focus();
  }
});

// ─── Reply DOM Refs ───────────────────────────────────────────────────────────
const replyPreview = document.getElementById('reply-preview');
const replySender  = document.getElementById('reply-preview-sender');
const replyText    = document.getElementById('reply-preview-text');
const replyCancel  = document.getElementById('reply-cancel-btn');
replyCancel.addEventListener('click', cancelReply);

/**
 * initiateReply(msgEl)
 * Extracts message content from the given .msg element and
 * populates the reply-preview composer above the input box.
 */
function initiateReply(msgEl) {
  const id = msgEl.dataset.id;
  if (!id) return;
  const isOut = msgEl.classList.contains('out');

  // Use .msg-text span so we don't accidentally pick up quoted-reply text
  const textEl = msgEl.querySelector('.msg-text');
  const text = textEl ? textEl.textContent.trim() : '';
  if (!text) return;

  const sender = isOut ? 'You' : 'Stranger';

  currentReplyTo = { id, text, sender };
  replySender.textContent = sender;
  replyText.textContent   = text;

  // Force re-animation on each new reply
  replyPreview.style.animation = 'none';
  void replyPreview.offsetWidth;
  replyPreview.style.animation = '';
  replyPreview.style.display   = 'flex';
  document.getElementById('message-input').focus();
}

function cancelReply() {
  currentReplyTo = null;
  replyPreview.style.display = 'none';
}

/* -- REACTIONS LOGIC -- */
const reactionMenu = document.getElementById('reaction-menu');
let activeReactionMsgId = null;

// Long press for mobile
let pressTimer;
messagesArea.addEventListener('touchstart', e => {
  const msg = e.target.closest('.msg');
  if (!msg) return;
  pressTimer = setTimeout(() => {
    openReactionMenu(e.touches[0].clientX, e.touches[0].clientY, msg.dataset.id);
  }, 500);
});
messagesArea.addEventListener('touchend', () => clearTimeout(pressTimer));
messagesArea.addEventListener('touchmove', () => clearTimeout(pressTimer));

// Right click for desktop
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
  reactionMenu.style.left = `${Math.min(x, window.innerWidth - reactionMenu.offsetWidth - 20)}px`;
  reactionMenu.style.top = `${Math.max(y - 50, 60)}px`;
}

// Click outside to close
document.addEventListener('click', e => {
  if (!e.target.closest('.reaction-menu') && reactionMenu.style.display === 'flex') {
    reactionMenu.style.display = 'none';
    activeReactionMsgId = null;
  }
});

// Select emoji from menu
document.querySelectorAll('.rm-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    if (!activeReactionMsgId || !currentRoom) return;
    const emoji = btn.dataset.emoji;
    socket.emit('send_reaction', { roomId: currentRoom, messageId: activeReactionMsgId, emoji });
    addReactionToMessage(activeReactionMsgId, emoji);
    showFloatingReaction(emoji);
    reactionMenu.style.display = 'none';
    activeReactionMsgId = null;
  });
});

function addReactionToMessage(msgId, emoji) {
  if (!msgId) return;
  const reactionsContainer = document.getElementById(`reactions-${msgId}`);
  if (!reactionsContainer) return;

  const existingBadge = Array.from(reactionsContainer.children).find(el => el.dataset.emoji === emoji);
  if (existingBadge) {
    const countSpan = existingBadge.querySelector('span');
    let count = parseInt(countSpan.textContent) || 1;
    countSpan.textContent = count + 1;
  } else {
    const badge = document.createElement('div');
    badge.className = 'msg-reaction-badge';
    badge.dataset.emoji = emoji;
    badge.innerHTML = `${emoji} <span>1</span>`;
    reactionsContainer.appendChild(badge);
  }
}

