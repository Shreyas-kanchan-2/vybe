// username.js — VYBE Client Username Manager

const STORAGE_KEY = 'vybe_username';

// ─── STATE ───────────────────────────────────────────────────────────────────
let _currentUsername = null;
let _socket          = null;
let _currentMood     = null;
let _isRegistered    = false;
let _registrationPromise = null;
let _registrationResolve = null;

// ─── PUBLIC API ──────────────────────────────────────────────────────────────

/**
 * Store the socket reference and mood without emitting anything.
 * Called once when the socket connects so the module has a handle.
 * Username registration is deferred until the user clicks Start.
 * @param {Socket} socket
 * @param {string|null} mood
 */
function attachSocket(socket, mood = null) {
  _socket      = socket;
  _currentMood = mood;
}

/**
 * Register (or re-register) the username with the server.
 * Call this when the user clicks "Start Chatting" — not on page load.
 * Sends the stored username from localStorage if one exists.
 * @param {string|null} mood — mood at the time of starting
 * @returns {Promise<string>} resolves with the assigned username
 */
function requestUsername(mood = null) {
  if (!_socket) return Promise.resolve(null);
  _currentMood = mood || _currentMood;
  _isRegistered = false;

  const stored = localStorage.getItem(STORAGE_KEY) || null;

  _registrationPromise = new Promise((resolve) => {
    _registrationResolve = resolve;
    setTimeout(() => {
      if (_registrationResolve === resolve) {
        _registrationResolve = null;
        _registrationPromise = null;
        resolve(_currentUsername);
      }
    }, 3000);
  });

  _socket.emit('register_username', {
    storedUsername: stored,
    mood: _currentMood
  });

  return _registrationPromise;
}

/**
 * Update the current mood (called when the user changes mood selection).
 * @param {string} mood
 */
function setMood(mood) {
  _currentMood = mood;
}

/**
 * Called when the server emits 'username_assigned'.
 * Persists to localStorage — does NOT render yet (rendering happens on match_found).
 * @param {string} username
 */
function onUsernameAssigned(username) {
  _currentUsername = username;
  localStorage.setItem(STORAGE_KEY, username);
  _isRegistered = true;

  const userId = (window.VybeSocial && typeof window.VybeSocial.getUserId === 'function')
    ? window.VybeSocial.getUserId()
    : 'none';
  const socketId = _socket ? _socket.id : 'unknown';
  console.log(`[USERNAME RECEIVED] socket.id: ${socketId} | username: ${username} | userId: ${userId} | timestamp: ${new Date().toISOString()}`);

  if (_registrationResolve) {
    _registrationResolve(username);
    _registrationResolve = null;
    _registrationPromise = null;
  }
}

/**
 * Render the username in the chat topbar.
 * Called from chat.js once the chat screen opens (match_found).
 * @param {string} username
 */
function renderMyUsername(username) {
  const el = document.getElementById('my-username');
  if (!el) return;
  el.textContent = username || _currentUsername || '';
  el.parentElement.classList.add('name-visible');
}

/**
 * Get the currently active username.
 * @returns {string|null}
 */
function getCurrentUsername() {
  return _currentUsername;
}

// ─── EXPORTS (browser global) ─────────────────────────────────────────────────
window.VybeUsername = {
  attachSocket,
  requestUsername,
  setMood,
  onUsernameAssigned,
  renderMyUsername,
  getCurrentUsername
};
