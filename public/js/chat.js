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
socket.on('receive_message', ({ message, anonymous, timestamp }) => {
  addMessage(message, 'in', anonymous, timestamp);
});

// Typing indicator
socket.on('partner_typing', ({ isTyping }) => {
  document.getElementById('typing-indicator').style.display = isTyping ? 'flex' : 'none';
});

// Reactions
socket.on('receive_reaction', ({ emoji }) => {
  showFloatingReaction(emoji);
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

function sendMessage() {
  const input = document.getElementById('message-input');
  const msg = input.value.trim();
  if (!msg || !currentRoom) return;

  socket.emit('send_message', {
    roomId: currentRoom,
    message: msg,
    anonymous: isAnonymous
  });

  addMessage(msg, 'out', isAnonymous, Date.now());
  input.value = '';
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
function addMessage(text, direction, anonymous, timestamp) {
  const area = document.getElementById('messages-area');
  const div = document.createElement('div');
  div.className = `msg ${direction}`;

  const time = new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  div.innerHTML = `
    <div class="msg-bubble">${escapeHtml(text)}</div>
    <div class="msg-time">${direction === 'in' ? (anonymous ? '👻' : '🙂') + ' ' : ''}${time}</div>
  `;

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
