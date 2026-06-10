// matchmaking.js — Mood-based queue & room manager

const { v4: uuidv4 } = require('uuid');

// Queue: { mood -> [{ socketId, mode, anonymous, timestamp }] }
const waitingQueues = {};

// Active rooms: { roomId -> { users: [socketId, socketId], mood, mode, createdAt } }
const activeRooms = {};

// User-to-room map: { socketId -> roomId }
const userRoomMap = {};

/**
 * Add a user to the matchmaking queue.
 * Returns a match { roomId, partnerId } if found, or null if waiting.
 */
function joinQueue(socketId, mood, mode, anonymous) {
  // Remove if already in queue (reconnect case)
  removeFromQueue(socketId);

  const key = `${mood}_${mode}`;

  if (!waitingQueues[key]) waitingQueues[key] = [];

  // Check if someone is already waiting with same mood+mode
  if (waitingQueues[key].length > 0) {
    const partner = waitingQueues[key].shift();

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

module.exports = { joinQueue, removeFromQueue, getUserRoom, leaveRoom, getStats, activeRooms, userRoomMap };

