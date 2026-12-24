// matchmaking.js — Mood-based queue & room manager

const { v4: uuidv4 } = require('uuid');

// Queue: { mood -> [{ socketId, mode, anonymous, timestamp }] }
const waitingQueues = {};

// Active rooms: { roomId -> { users: [socketId, socketId], mood, mode, createdAt } }
const activeRooms = {};

// User-to-room map: { socketId -> roomId }
const userRoomMap = {};

// Grace period storage: { key -> { roomId, partnerId, timeout, mood, mode, username, userId, timestamp } }
const disconnectGrace = {};
const GRACE_PERIOD_MS = 15000; // 15 seconds

/**
 * Add a user to the matchmaking queue.
 * Returns a match { roomId, partnerId } if found, or null if waiting.
 */
function joinQueue(socketId, mood, mode, anonymous) {
  // Remove if already in queue (reconnect case)
  removeFromQueue(socketId);

  const key = `${mood}_${mode}`;

  if (!waitingQueues[key]) waitingQueues[key] = [];

  // 1. Check for exact match with same mood + mode
  const partnerIndex = waitingQueues[key].findIndex(u => u.socketId !== socketId);
  if (partnerIndex !== -1) {
    const [partner] = waitingQueues[key].splice(partnerIndex, 1);
    if (waitingQueues[key].length === 0) delete waitingQueues[key];

    // Create a room
    const roomId = uuidv4();
    activeRooms[roomId] = {
      users: [partner.socketId, socketId],
      mood,
      mode,
      createdAt: Date.now()
    };

    userRoomMap[partner.socketId] = roomId;
    userRoomMap[socketId] = roomId;

    return { roomId, partnerId: partner.socketId, partnerAnon: partner.anonymous };
  }

  // 2. Fallback: check for any partner waiting in the same mode regardless of mood
  for (const qKey in waitingQueues) {
    if (qKey.endsWith(`_${mode}`)) {
      const altIndex = waitingQueues[qKey].findIndex(u => u.socketId !== socketId);
      if (altIndex !== -1) {
        const [partner] = waitingQueues[qKey].splice(altIndex, 1);
        if (waitingQueues[qKey].length === 0) delete waitingQueues[qKey];

        const roomId = uuidv4();
        activeRooms[roomId] = {
          users: [partner.socketId, socketId],
          mood,
          mode,
          createdAt: Date.now()
        };

        userRoomMap[partner.socketId] = roomId;
        userRoomMap[socketId] = roomId;

        return { roomId, partnerId: partner.socketId, partnerAnon: partner.anonymous };
      }
    }
  }

  // No match yet — add to queue
  waitingQueues[key].push({ socketId, mood, mode, anonymous, timestamp: Date.now() });
  return null;
}

/**
 * Remove user from any queue they're in.
 */
function removeFromQueue(socketId) {
  for (const key in waitingQueues) {
    waitingQueues[key] = waitingQueues[key].filter(u => u.socketId !== socketId);
    if (waitingQueues[key].length === 0) delete waitingQueues[key];
  }
}

/**
 * Get the room a user is currently in.
 */
function getUserRoom(socketId) {
  const roomId = userRoomMap[socketId];
  if (!roomId) return null;
  return { roomId, room: activeRooms[roomId] };
}

/**
 * Remove user from their active room.
 * Returns the partnerId so we can notify them.
 */
function leaveRoom(socketId) {
  const roomId = userRoomMap[socketId];
  if (!roomId) return null;

  const room = activeRooms[roomId];
  if (!room) return null;

  const partnerId = room.users.find(id => id !== socketId);

  // Cleanup
  delete activeRooms[roomId];
  delete userRoomMap[socketId];
  if (partnerId) delete userRoomMap[partnerId];

  return { roomId, partnerId };
}

/**
 * Stats for monitoring
 */
function getStats() {
  const totalWaiting = Object.values(waitingQueues).reduce((a, q) => a + q.length, 0);
  return {
    activeRooms: Object.keys(activeRooms).length,
    totalWaiting,
    queues: Object.keys(waitingQueues).map(k => ({
      key: k,
      count: waitingQueues[k].length
    }))
  };
}

module.exports = { joinQueue, removeFromQueue, getUserRoom, leaveRoom, getStats, activeRooms, userRoomMap, startGracePeriod, tryRestoreSession, GRACE_PERIOD_MS };

/**
 * Store a disconnecting user's room state for potential reconnection.
 */
function startGracePeriod(socketId, roomId, partnerId, metadata = {}) {
  const key = metadata.userId || socketId;
  // Clear any existing grace period for this key
  if (disconnectGrace[key]) {
    clearTimeout(disconnectGrace[key].timeout);
  }
  disconnectGrace[key] = {
    roomId,
    partnerId,
    socketId,
    ...metadata,
    timestamp: Date.now()
  };

  const timeout = setTimeout(() => {
    delete disconnectGrace[key];
    console.log(`[Grace Period] Expired for ${key}. Room ${roomId} permanently destroyed.`);
    // Clean up the room if it still exists
    if (activeRooms[roomId]) {
      const room = activeRooms[roomId];
      const otherUser = room.users.find(id => id !== socketId);
      delete activeRooms[roomId];
      delete userRoomMap[socketId];
      if (otherUser) delete userRoomMap[otherUser];
    }
  }, GRACE_PERIOD_MS);

  disconnectGrace[key].timeout = timeout;
  console.log(`[Grace Period] Started for ${key}. Room ${roomId} preserved for ${GRACE_PERIOD_MS / 1000}s.`);
}

/**
 * Attempt to restore a reconnecting user to their previous room.
 * Returns restoration data or null if no grace period is active.
 */
function tryRestoreSession(userId) {
  if (!userId) return null;
  const grace = disconnectGrace[userId];
  if (!grace) return null;

  clearTimeout(grace.timeout);
  delete disconnectGrace[userId];

  // Verify the room still exists
  if (!activeRooms[grace.roomId]) return null;

  console.log(`[Grace Period] Restored session for ${userId}. Room ${grace.roomId}.`);
  return grace;
}
const { attachBot } = require('./vybeBot');

// when user joins queue with their mood
const timer = setTimeout(() => {
  if (!user.matched) user.stopBot = attachBot(user.socket, user.mood);
}, 5000); // wait 8s for a real match first

// when a real match is found
clearTimeout(timer);
user.stopBot?.();
user.matched = true;