// username.js — VYBE Client Username Manager

const STORAGE_KEY = 'vybe_username';

// ─── STATE ───────────────────────────────────────────────────────────────────
let _currentUsername = null;
let _socket          = null;
let _currentMood     = null;

// ─── PUBLIC API ──────────────────────────────────────────────────────────────

/**
 * Initialise the username system.
 * Called once after the socket is ready.
 * @param {Socket} socket — the live socket.io instance
 * @param {string|null} mood — current mood selection
 */
function initUsername(socket, mood = null) {
  _socket      = socket;
  _currentMood = mood;

  const stored = localStorage.getItem(STORAGE_KEY) || null;

  socket.emit('register_username', {
    storedUsername: stored,
    mood
  });
}

/**
 * Update the current mood (called when the user changes mood selection).
 * @param {string} mood
 */
function setMood(mood) {
  _currentMood = mood;
}

/**
 * Request a brand-new unique username from the server.
 * Triggers the regenerate button spin animation automatically.
 */
function triggerRegenerate() {
  if (!_socket) return;
  _socket.emit('regenerate_username', { mood: _currentMood });

  // Spin the regen button for feedback
  const btn = document.getElementById('regen-btn');
  if (btn) {
    btn.classList.add('spinning');
    setTimeout(() => btn.classList.remove('spinning'), 600);
  }
}

/**
 * Called when the server emits 'username_assigned'.
 * Persists to localStorage and updates all UI surfaces.
 * @param {string} username
 */
function onUsernameAssigned(username) {
  _currentUsername = username;
  localStorage.setItem(STORAGE_KEY, username);
  _renderUsername(username);
}

/**
 * Get the currently active username.
 * @returns {string|null}
 */
function getCurrentUsername() {
  return _currentUsername;
}

// ─── RENDERING ───────────────────────────────────────────────────────────────

/**
 * Update all username display elements in the DOM.
 * @param {string} username
 */
function _renderUsername(username) {
  const nameEl = document.getElementById('my-username');
  if (!nameEl) return;

  // Animate out → update → animate in
  nameEl.classList.add('name-updating');
  setTimeout(() => {
    nameEl.textContent = username;
    nameEl.classList.remove('name-updating');
    nameEl.classList.add('name-updated');
    setTimeout(() => nameEl.classList.remove('name-updated'), 400);
  }, 150);
}

/**
 * Display the partner's username in the chat topbar.
 * @param {string|null} partnerUsername
 * @param {boolean} partnerAnonymous
 */
function renderPartnerUsername(partnerUsername, partnerAnonymous) {
  const el = document.getElementById('partner-name');
  if (!el) return;

  if (partnerAnonymous || !partnerUsername) {
    el.textContent = '👻 Anonymous';
    el.classList.add('is-anon');
  } else {
    el.textContent = partnerUsername;
    el.classList.remove('is-anon');
  }

  el.style.display = 'inline-flex';
}

// ─── EXPORTS (browser global) ─────────────────────────────────────────────────
window.VybeUsername = {
  initUsername,
  setMood,
  triggerRegenerate,
  onUsernameAssigned,
  getCurrentUsername,
  renderPartnerUsername
};
