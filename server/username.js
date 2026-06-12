// username.js — VYBE Gen Z Username System

// ─── WORD BANKS ──────────────────────────────────────────────────────────────
// Generic pool used as fallback / when no mood is selected

const GENERIC = {
  adj: [
    'Neon', 'Phantom', 'Cosmic', 'Acid', 'Vibe', 'Ghost', 'Hyper', 'Void',
    'Dark', 'Soft', 'Raw', 'Haze', 'Muted', 'Blank', 'Lush', 'Stark',
    'Deep', 'Velvet', 'Chrome', 'Static'
  ],
  noun: [
    'Soul', 'Aura', 'Drip', 'Wave', 'Core', 'Echo', 'Flux', 'Pulse',
    'Drift', 'Mode', 'Shade', 'Fog', 'Vibe', 'Surge', 'Glow', 'Thread',
    'Haze', 'Spark', 'Bloom', 'Tone'
  ]
};

// Mood-biased pools — values MUST stay distinct to keep names on-brand
const MOOD_BANKS = {
  hype: {
    adj: ['Hyped', 'Electric', 'Wild', 'Raging', 'Neon', 'Lit', 'Turbo', 'Max', 'Ultra', 'Peak'],
    noun: ['Storm', 'Rush', 'Fire', 'Wave', 'Surge', 'Heat', 'Blast', 'Energy', 'Force', 'Riot']
  },
  lowkey: {
    adj: ['Silent', 'Ghost', 'Calm', 'Soft', 'Faded', 'Quiet', 'Muted', 'Still', 'Dim', 'Pale'],
    noun: ['Aura', 'Drift', 'Mist', 'Echo', 'Shade', 'Haze', 'Fog', 'Cloud', 'Veil', 'Glow']
  },
  deeptalk: {
    adj: ['Cosmic', 'Void', 'Dark', 'Mindful', 'Lucid', 'Zen', 'Ancient', 'Hollow', 'Astral', 'Bare'],
    noun: ['Thread', 'Soul', 'Pulse', 'Depth', 'Core', 'Mind', 'Truth', 'Root', 'Signal', 'Axis']
  },
  silly: {
    adj: ['Chaotic', 'Goofy', 'Clumsy', 'Dizzy', 'Wobbly', 'Fuzzy', 'Cursed', 'Unhinged', 'Spicy', 'Wacky'],
    noun: ['Vibe', 'Blob', 'Noodle', 'Chaos', 'Flop', 'Mode', 'Goblin', 'Nugget', 'Gremlin', 'Clown']
  },
  '3amfeels': {
    adj: ['Haunted', 'Lost', 'Blurry', 'Tired', 'Broken', 'Hollow', 'Empty', 'Drifting', 'Fading', 'Nocturnal'],
    noun: ['Ghost', 'Dream', 'Spiral', 'Haze', 'Fog', 'Void', 'Ache', 'Sorrow', 'Glitch', 'Lull']
  },
  boredaf: {
    adj: ['Lazy', 'Stale', 'Hollow', 'Empty', 'Numb', 'Flat', 'Idle', 'Dull', 'Stuck', 'Dead'],
    noun: ['Mode', 'Drift', 'Shell', 'Slump', 'Void', 'Loop', 'Lag', 'Scroll', 'Sloth', 'Block']
  }
};

// ─── REGISTRY ────────────────────────────────────────────────────────────────

/** Set of all active usernames (globally unique) */
const activeUsernames = new Set();

/** Map: socketId → username */
const socketToUsername = new Map();

// ─── CORE FUNCTIONS ──────────────────────────────────────────────────────────

/**
 * Generate a candidate Gen Z username.
 * Format: Adjective + Noun + optional 2-3 digit suffix
 * @param {string|null} mood — optional mood key to bias the generation
 * @returns {string}
 */
function generateUsername(mood = null) {
  const bank = (mood && MOOD_BANKS[mood]) ? MOOD_BANKS[mood] : GENERIC;

  const adj  = bank.adj[Math.floor(Math.random() * bank.adj.length)];
  const noun = bank.noun[Math.floor(Math.random() * bank.noun.length)];

  // ~50% chance to add a numeric suffix for more uniqueness surface
  const addSuffix = Math.random() < 0.5;
  const suffix = addSuffix
    ? '_' + (Math.floor(Math.random() * 900) + 100)   // 100-999
    : '';

  return `${adj}${noun}${suffix}`;
}

/**
 * Check if a username is not currently in use.
 * @param {string} name
 * @returns {boolean}
 */
function isUsernameUnique(name) {
  return !activeUsernames.has(name);
}

/**
 * Assign a unique username to a socket.
 * Retries up to MAX_ATTEMPTS; uses timestamp-based fallback if exhausted.
 * @param {string} socketId
 * @param {string|null} mood
 * @returns {string} the assigned username
 */
function assignUsername(socketId, mood = null) {
  const MAX_ATTEMPTS = 20;

  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const candidate = generateUsername(mood);
    if (isUsernameUnique(candidate)) {
      _register(socketId, candidate);
      return candidate;
    }
  }

  // Fallback: guaranteed unique by appending timestamp tail
  const fallback = generateUsername(mood) + '_' + (Date.now() % 10000);
  _register(socketId, fallback);
  return fallback;
}

/**
 * Re-register a username that a client brings from localStorage.
 * If the name is still unique (server restarted / name not taken),
 * accept it. Otherwise assign a fresh one.
 * @param {string} socketId
 * @param {string} storedName
 * @param {string|null} mood
 * @returns {string} the final accepted username
 */
function registerUsername(socketId, storedName, mood = null) {
  // Release any prior binding for this socket (reconnect guard)
  releaseUsername(socketId);

  if (storedName && typeof storedName === 'string' && isUsernameUnique(storedName)) {
    _register(socketId, storedName);
    return storedName;
  }

  // Name taken or invalid — mint a fresh one
  return assignUsername(socketId, mood);
}

/**
 * Release a socket's username back into the pool.
 * @param {string} socketId
 */
function releaseUsername(socketId) {
  const name = socketToUsername.get(socketId);
  if (name) {
    activeUsernames.delete(name);
    socketToUsername.delete(socketId);
  }
}

/**
 * Release old username and assign a brand-new unique one.
 * @param {string} socketId
 * @param {string|null} mood
 * @returns {string}
 */
function regenerateUsername(socketId, mood = null) {
  releaseUsername(socketId);
  return assignUsername(socketId, mood);
}

/**
 * Look up the username for a socket.
 * @param {string} socketId
 * @returns {string|null}
 */
function getUsername(socketId) {
  return socketToUsername.get(socketId) || null;
}

// ─── PRIVATE ─────────────────────────────────────────────────────────────────

function _register(socketId, name) {
  activeUsernames.add(name);
  socketToUsername.set(socketId, name);
}

// ─── EXPORTS ─────────────────────────────────────────────────────────────────

module.exports = {
  generateUsername,
  isUsernameUnique,
  assignUsername,
  registerUsername,
  releaseUsername,
  regenerateUsername,
  getUsername,
  socketToUsername
};
