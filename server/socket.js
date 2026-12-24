// socket.js — All Socket.io events (VYBE)
// Includes: matchmaking, chat, WebRTC, reactions + new social layer (friend requests, VHOMIES)

const { joinQueue, removeFromQueue, getUserRoom, leaveRoom, getStats, activeRooms, userRoomMap, startGracePeriod, tryRestoreSession, GRACE_PERIOD_MS } = require('./matchmaking');
const { isBanned, checkMessage, reportUser } = require('./moderation');
const { registerUsername, regenerateUsername, releaseUsername, getUsername, socketToUsername, isUsernameUnique, assignUsername } = require('./username');
const { setRecipient } = require('./mediaStore');
const socialController = require('./controllers/socialController');
const jwt = require('jsonwebtoken');
const { getJwtAccessSecret } = require('./routes/auth');

// In-memory mappings for presence/routing since sockets disconnect frequently
const connectedUsers = new Map(); // socket.id -> userId
const userStatus = new Map(); // userId -> { online, lastSeen }


const matchmakingTimers = new Map();


module.exports = function setupSockets(io) {
  function logDebug(tag, info) {
    const infoStr = Object.entries(info)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ');
    console.log(`${tag} ${infoStr}`);
  }

  function logAudit(tag, socketId, usernameVal = null, userIdVal = null) {
    const username = usernameVal || getUsername(socketId) || 'unknown';
    const userId = userIdVal || connectedUsers.get(socketId) || 'none';
    console.log(`${tag} socket.id: ${socketId} | username: ${username} | userId: ${userId} | timestamp: ${new Date().toISOString()}`);
  }

  // ─── ROOM MEMBERSHIP VERIFICATION ─────────────────────────────────
  function isInRoom(socketId, roomId) {
    if (!roomId) return false;
    const room = activeRooms[roomId];
    if (!room) return false;
    return room.users.includes(socketId);
  }

  // ─── SOCKET.IO JWT AUTH MIDDLEWARE ─────────────────────────────────
  io.use((socket, next) => {
    const token = socket.handshake.auth?.token;
    // Allow guest connections (no token) — they get limited capabilities
    if (!token) {
      socket.isGuest = true;
      socket.userId = null;
      return next();
    }
    try {
      const decoded = jwt.verify(token, getJwtAccessSecret());
      socket.isGuest = false;
      socket.userId = decoded.userId;
      socket.userEmail = decoded.email;
      next();
    } catch (err) {
      console.error(`[Socket Auth] JWT verification failed for ${socket.id}:`, err.message);
      next(new Error('Authentication failed: Invalid or expired token'));
    }
  });

  function _cleanupSocket(socketId) {
    const timer = matchmakingTimers.get(socketId);
    if (timer) {
      clearTimeout(timer);
      matchmakingTimers.delete(socketId);
    }

    const username = getUsername(socketId);

    const statsBefore = getStats();
    removeFromQueue(socketId);
    const statsAfter = getStats();
    if (statsBefore.totalWaiting > statsAfter.totalWaiting) {
      logDebug('[QUEUE REMOVE]', { socketId, username: username || 'unknown', queueState: JSON.stringify(statsAfter.queues) });
    }

    if (username) {
      releaseUsername(socketId);
    }

    const result = leaveRoom(socketId);
    if (result) {
      const { roomId, partnerId } = result;
      logDebug('[MATCH DESTROYED]', { roomId, triggerSocketId: socketId, partnerSocketId: partnerId || 'none' });
      if (partnerId) {
        if (partnerId.startsWith('bot_')) {
          releaseUsername(partnerId);
        } else {
          io.to(partnerId).emit('partner_disconnected');
          logDebug('[PARTNER NOTIFIED]', { partnerSocketId: partnerId, event: 'partner_disconnected' });
          io.sockets.sockets.get(partnerId)?.leave(roomId);
        }
      }
    }

    connectedUsers.delete(socketId);
  }

  io.on('connection', (socket) => {
    const userIp = socket.handshake.headers['x-forwarded-for'] || socket.handshake.address;
    console.log(`✅ User connected: ${socket.id} (IP: ${userIp})`);
    logDebug('[SOCKET CONNECT]', { socketId: socket.id, ip: userIp });

    // Prevent socket errors from crashing the server
    socket.on('error', (err) => {
      console.error(`Socket error for ${socket.id}:`, err);
    });

    // ─── USERNAME ──────────────────────────────────────────────────

    socket.on('register_username', ({ storedUsername, mood } = {}) => {
      if (storedUsername) {
        let staleSocketId = null;
        for (const [sId, name] of socketToUsername.entries()) {
          if (name === storedUsername && sId !== socket.id) {
            staleSocketId = sId;
            break;
          }
        }
        if (staleSocketId) {
          logDebug('[STALE CLEANUP]', { staleSocketId, username: storedUsername, reason: 'guest_reconnect' });
          _cleanupSocket(staleSocketId);
          io.sockets.sockets.get(staleSocketId)?.disconnect(true);
        }
      }

      const isRestored = storedUsername && isUsernameUnique(storedUsername);
      const name = registerUsername(socket.id, storedUsername, mood);

      if (isRestored) {
        logAudit('[USERNAME RESTORE]', socket.id, name);
      } else {
        logAudit('[USERNAME REGISTER]', socket.id, name);
      }

      socket.emit('username_assigned', { username: name });
      logAudit('[USERNAME SENT]', socket.id, name);
      console.log(`🏷️  Username assigned: ${name} → ${socket.id}`);
      logDebug('[SOCKET CONNECT]', { socketId: socket.id, username: name, mood: mood || 'none' });
    });

    socket.on('regenerate_username', ({ mood } = {}) => {
      const name = regenerateUsername(socket.id, mood);
      socket.emit('username_assigned', { username: name });
      console.log(`🔄 Username regenerated: ${name} → ${socket.id}`);
    });

    // ─── SOCIAL LAYER: USER REGISTRATION ─────────────────────────
    // Called right after socket connects, with the persistent userId from localStorage

    socket.on('register_user', async ({ userId: clientUserId, username, moodPref } = {}) => {
      // Use JWT-verified userId if available; fall back to client-supplied for guests
      const userId = socket.userId || clientUserId;
      if (!userId) return;

      // If authenticated via JWT, reject mismatched userId to prevent impersonation
      if (socket.userId && clientUserId && socket.userId !== clientUserId) {
        console.warn(`[Socket Auth] Impersonation attempt blocked: socket ${socket.id} JWT userId=${socket.userId} tried to register as ${clientUserId}`);
        socket.emit('auth_error', { message: 'User ID mismatch. Please re-authenticate.' });
        return;
      }

      // If NOT authenticated (guest), prevent registering with a userId of a registered account
      if (!socket.userId && clientUserId) {
        const User = require('./models/User');
        const userRec = await User.findOne({ userId: clientUserId });
        if (userRec && userRec.passwordHash) {
          console.warn(`[Socket Auth] Guest impersonation attempt blocked: socket ${socket.id} tried to register as registered user ${clientUserId}`);
          socket.emit('auth_error', { message: 'Authentication required for this account.' });
          return;
        }
      }

      let staleSocketId = null;
      for (const [sId, uId] of connectedUsers.entries()) {
        if (uId === userId && sId !== socket.id) {
          staleSocketId = sId;
          break;
        }
      }
      if (staleSocketId) {
        const staleUsername = getUsername(staleSocketId) || 'unknown';
        logDebug('[STALE CLEANUP]', { staleSocketId, userId, username: staleUsername, reason: 'user_reconnect' });
        _cleanupSocket(staleSocketId);
        io.sockets.sockets.get(staleSocketId)?.disconnect(true);
      }

      // Attempt session restoration from grace period
      const restored = tryRestoreSession(userId);
      if (restored) {
        const { roomId, partnerId, mood, mode } = restored;
        // Update the room's user list to use new socket ID
        const restoredRoom = activeRooms[roomId];
        if (restoredRoom) {
          const idx = restoredRoom.users.indexOf(restored.socketId);
          if (idx !== -1) restoredRoom.users[idx] = socket.id;
          else restoredRoom.users.push(socket.id);
          
          // Re-register in room maps
          userRoomMap[socket.id] = roomId;
          socket.join(roomId);
          
          const partnerUsername = getUsername(partnerId) || 'unknown';
          socket.emit('session_restored', {
            roomId,
            mood,
            mode,
            partnerUsername,
            partnerId: connectedUsers.get(partnerId) || null
          });
          
          // Notify partner that user reconnected
          if (partnerId && !partnerId.startsWith('bot_')) {
            io.to(partnerId).emit('partner_reconnected');
          }
          
          console.log(`🔄 Session restored for ${userId} in room ${roomId}`);
        }
      }

      socket.userId = userId;
      connectedUsers.set(socket.id, userId);
      userStatus.set(userId, { online: true, lastSeen: null });
      
      socket.join(`user:${userId}`);
      
      try {
        const user = await socialController.findOrCreateUser(userId, username, moodPref);
        console.log(`👤 Social user registered: ${user.username} (${userId}) → ${socket.id}`);
        logDebug('[SOCKET CONNECT]', { socketId: socket.id, userId, username: user.username });

        // Synchronize in-memory username registry
        const registeredName = registerUsername(socket.id, user.username, moodPref);
        logAudit('[USERNAME RESTORE]', socket.id, registeredName, userId);
        logAudit('[USERNAME SENT]', socket.id, registeredName, userId);

        // Notify all online VHOMIES that this user came online
        const vhomies = await socialController.getVhomies(userId);
        for (const vh of vhomies) {
          io.to(`user:${vh.userId}`).emit('vhomie_online', {
            userId,
            username: user.username,
            online: true
          });
        }

        // Send back unread notification count
        const unreadCount = await socialController.getUnreadNotificationCount(userId);
        socket.emit('user_registered', {
          userId,
          username: user.username,
          unreadCount
        });
      } catch (err) {
        console.error('Error registering user:', err);
      }
    });

    // ─── MATCHMAKING ─────────────────────────────────────────────

    socket.on('find_match', ({ mood, mode, anonymous }) => {
      console.log(`🔍 ${socket.id} looking for match | mood:${mood} mode:${mode}`);

      if (isBanned(userIp)) {
        socket.emit('waiting', { mood, mode });
        return;
      }

      // Ensure username is registered to prevent "unknown"
      let myUsername = getUsername(socket.id);
      if (!myUsername) {
        myUsername = assignUsername(socket.id, mood);
        logAudit('[USERNAME REGISTER]', socket.id, myUsername);
        socket.emit('username_assigned', { username: myUsername });
        logAudit('[USERNAME SENT]', socket.id, myUsername);
      }

      logAudit('[MATCH REQUEST]', socket.id, myUsername);

      // ROOM GUARD: Check if socket is in an active room before joining queue or matching
      const existingRoomInfo = getUserRoom(socket.id);
      if (existingRoomInfo) {
        const { roomId, room } = existingRoomInfo;
        const partnerId = room.users.find(id => id !== socket.id);
        
        logDebug('[MATCH DESTROYED]', { roomId, triggerSocketId: socket.id, partnerSocketId: partnerId || 'none' });
        
        leaveRoom(socket.id); // Removes room and mapping for both
        socket.leave(roomId);

        if (partnerId) {
          if (partnerId.startsWith('bot_')) {
            releaseUsername(partnerId);
          } else {
            io.to(partnerId).emit('partner_disconnected');
            logDebug('[PARTNER NOTIFIED]', { partnerSocketId: partnerId, event: 'partner_disconnected' });
            io.sockets.sockets.get(partnerId)?.leave(roomId);
          }
        }
      }

      // Clear any existing timer for this socket
      const existingTimer = matchmakingTimers.get(socket.id);
      if (existingTimer) {
        clearTimeout(existingTimer);
        matchmakingTimers.delete(socket.id);
      }

      let result = joinQueue(socket.id, mood, mode, anonymous);

      // Verify partner socket is active
      if (result) {
        let partnerSocket = io.sockets.sockets.get(result.partnerId);
        if (!partnerSocket || (!partnerSocket.connected && !result.partnerId.startsWith('bot_'))) {
          console.log(`⚠️ Partner ${result.partnerId} is disconnected, retrying match for ${socket.id}...`);
          leaveRoom(result.partnerId);
          removeFromQueue(result.partnerId);
          result = joinQueue(socket.id, mood, mode, anonymous);
        }
      }

      if (result) {
        const { roomId, partnerId, partnerAnon } = result;

        // Clear the timer for the matched partner!
        const partnerTimer = matchmakingTimers.get(partnerId);
        if (partnerTimer) {
          clearTimeout(partnerTimer);
          matchmakingTimers.delete(partnerId);
        }

        // Resolve both usernames to include in match_found
        const myUsernameResolved = getUsername(socket.id) || myUsername || 'unknown';
        const partnerUsername = getUsername(partnerId) || 'unknown';

        const myUserId = connectedUsers.get(socket.id) || 'none';
        const partnerUserId = connectedUsers.get(partnerId) || 'none';

        logAudit('[MATCH FOUND]', socket.id, myUsernameResolved, myUserId);
        logAudit('[MATCH FOUND]', partnerId, partnerUsername, partnerUserId);

        logDebug('[QUEUE REMOVE]', { socketId: partnerId, username: partnerUsername, queueState: JSON.stringify(getStats().queues) });
        logDebug('[MATCH CREATED]', { roomId, socketId1: socket.id, username1: myUsernameResolved, socketId2: partnerId, username2: partnerUsername, mood, mode });

        socket.join(roomId);
        io.sockets.sockets.get(partnerId)?.join(roomId);

        // Track match count for both users (not strictly awaited to not block matchmaking)
        
        if (myUserId && myUserId !== 'none') socialController.updateUserProfile(myUserId, { $inc: { matchesCount: 1 } }).catch(()=>{});
        if (partnerUserId && partnerUserId !== 'none') socialController.updateUserProfile(partnerUserId, { $inc: { matchesCount: 1 } }).catch(()=>{});

        socket.emit('match_found', {
          roomId,
          mood,
          mode,
          isInitiator: false,
          partnerAnonymous: partnerAnon,
          yourUsername: myUsernameResolved,
          partnerUsername,
          partnerUserId: partnerUserId !== 'none' ? partnerUserId : null
        });
        logAudit('[USERNAME SENT]', socket.id, partnerUsername, myUserId);

        io.to(partnerId).emit('match_found', {
          roomId,
          mood,
          mode,
          isInitiator: true,
          partnerAnonymous: anonymous,
          yourUsername: partnerUsername,
          partnerUsername: myUsernameResolved,
          partnerUserId: myUserId !== 'none' ? myUserId : null
        });
        logAudit('[USERNAME SENT]', partnerId, myUsernameResolved, partnerUserId);

        console.log(`🎉 Match! Room: ${roomId} | ${socket.id} (${myUsernameResolved}) ↔ ${partnerId} (${partnerUsername})`);
      } else {
        logDebug('[QUEUE ADD]', { socketId: socket.id, username: myUsername, mood, mode, queueState: JSON.stringify(getStats().queues) });

        socket.emit('waiting', { mood, mode });
        console.log(`⏳ ${socket.id} waiting for match...`);

        // Start a 6-second timeout to fall back to the bot
        const botTimer = setTimeout(async () => {
          const { chooseBotPersonality, startBotConversation, isOpenAIHealthy } = require('./chatbot');
          
          const isHealthy = await isOpenAIHealthy();
          if (matchmakingTimers.get(socket.id) !== botTimer || !socket.connected) return;
          if (!isHealthy) {
            console.log(`[Bot Match] OpenAI is unhealthy. Keeping ${socket.id} in real user matchmaking queue.`);
            matchmakingTimers.delete(socket.id);
            return;
          }

          matchmakingTimers.delete(socket.id);
          
          const statsBefore = getStats();
          removeFromQueue(socket.id);
          const statsAfter = getStats();
          if (statsBefore.totalWaiting > statsAfter.totalWaiting) {
            logDebug('[QUEUE REMOVE]', { socketId: socket.id, username: myUsername, queueState: JSON.stringify(statsAfter.queues) });
          }

          // Create bot room
          const { v4: uuidv4 } = require('uuid');
          const { assignUsername } = require('./username');

          const botId = `bot_${uuidv4()}`;
          const botUsername = assignUsername(botId, mood);
          const roomId = uuidv4();

          activeRooms[roomId] = {
            roomId,
            users: [socket.id, botId],
            mood,
            mode: 'text', // force to text mode for bot interaction
            createdAt: Date.now(),
            isBotRoom: true,
            botId,
            botUsername,
            botPersonality: chooseBotPersonality(mood),
            messageCount: 0,
            maxMessages: Math.floor(Math.random() * 16) + 10, // 10 to 25 messages
            chatHistory: [],
            suggestiveCount: 0,
            shouldEnd: false
          };

          // Register in mappings
          userRoomMap[socket.id] = roomId;
          userRoomMap[botId] = roomId;

          const myUserId = connectedUsers.get(socket.id) || 'none';
          logAudit('[MATCH FOUND]', socket.id, myUsername, myUserId);
          logAudit('[MATCH FOUND]', botId, botUsername, 'bot');

          logDebug('[MATCH CREATED]', { roomId, socketId1: socket.id, username1: myUsername, socketId2: botId, username2: botUsername, mood, mode: 'text' });

          // Join room for the real socket
          socket.join(roomId);

          // Emit match_found (forcing mode: 'text')
          socket.emit('match_found', {
            roomId,
            mood,
            mode: 'text', // force text mode so user can type
            isInitiator: true, // user is initiator
            partnerAnonymous: anonymous,
            yourUsername: myUsername,
            partnerUsername: botUsername
          });
          logAudit('[USERNAME SENT]', socket.id, botUsername, myUserId);

          console.log(`🤖 Fallback Match! Room: ${roomId} | ${socket.id} (${myUsername}) ↔ Bot: ${botId} (${botUsername})`);

          // Start the bot greeting timer
          startBotConversation(socket, activeRooms[roomId]);

        }, 5000);

        matchmakingTimers.set(socket.id, botTimer);
      }
    });

    socket.on('cancel_search', () => {
      const timer = matchmakingTimers.get(socket.id);
      if (timer) {
        clearTimeout(timer);
        matchmakingTimers.delete(socket.id);
      }
      const myUsername = getUsername(socket.id) || 'unknown';
      const statsBefore = getStats();
      removeFromQueue(socket.id);
      const statsAfter = getStats();
      if (statsBefore.totalWaiting > statsAfter.totalWaiting) {
        logDebug('[QUEUE REMOVE]', { socketId: socket.id, username: myUsername, queueState: JSON.stringify(statsAfter.queues) });
      }
      socket.emit('search_cancelled');
      console.log(`❌ ${socket.id} cancelled search`);
    });

    // ─── TEXT CHAT ────────────────────────────────────────────────

    socket.on('send_message', async ({ roomId, message, anonymous, id, replyTo, media }) => {
      if ((!message || message.trim().length === 0) && !media) return;
      if (message && message.length > 500) return;
      if (!isInRoom(socket.id, roomId)) {
        console.warn(`[Room Auth] Rejected send_message from ${socket.id} for room ${roomId} — not a member`);
        return;
      }

      let processedMessage = message ? message.trim() : '';

      if (processedMessage) {
        const modResult = checkMessage(userIp, processedMessage);
        if (!modResult.allowed) {
          if (modResult.replaceMessage) {
            processedMessage = "Message removed due to policy violation";
          } else {
            return;
          }
        }
      }

      const data = {
        id,
        message: processedMessage,
        senderId: socket.id,
        anonymous,
        timestamp: Date.now(),
        replyTo,
        media
      };

      if (media && media.viewOnce && media.id) {
        const roomInfo = getUserRoom(socket.id);
        if (roomInfo) {
          const partnerSocketId = roomInfo.room.users.find(uid => uid !== socket.id);
          if (partnerSocketId) await setRecipient(media.id, partnerSocketId);
        }
      }

      socket.to(roomId).emit('receive_message', data);

      // If room is a bot room, route to chatbot controller
      const room = activeRooms[roomId];
      if (room && room.isBotRoom) {
        const { handleBotMessage } = require('./chatbot');
        handleBotMessage(socket, room, processedMessage, data);
      }
    });

    socket.on('media_opened', ({ roomId, mediaId }) => {
      if (!isInRoom(socket.id, roomId)) return;
      socket.to(roomId).emit('media_opened', { mediaId });
    });

    socket.on('media_screenshot', ({ roomId, mediaId }) => {
      if (!isInRoom(socket.id, roomId)) return;
      socket.to(roomId).emit('media_screenshot', { mediaId });
    });

    socket.on('typing', ({ roomId, isTyping }) => {
      if (!isInRoom(socket.id, roomId)) return;
      socket.to(roomId).emit('partner_typing', { isTyping });
    });

    // ─── WEBRTC SIGNALING ────────────────────────────────────────

    socket.on('webrtc_offer', ({ roomId, offer }) => {
      if (!isInRoom(socket.id, roomId)) return;
      socket.to(roomId).emit('webrtc_offer', { offer, senderId: socket.id });
    });

    socket.on('webrtc_answer', ({ roomId, answer }) => {
      if (!isInRoom(socket.id, roomId)) return;
      socket.to(roomId).emit('webrtc_answer', { answer, senderId: socket.id });
    });

    socket.on('webrtc_ice', ({ roomId, candidate }) => {
      if (!isInRoom(socket.id, roomId)) return;
      socket.to(roomId).emit('webrtc_ice', { candidate, senderId: socket.id });
    });

    // ─── REACTIONS ───────────────────────────────────────────────

    socket.on('send_reaction', ({ roomId, messageId, emoji }) => {
      if (!isInRoom(socket.id, roomId)) return;
      socket.to(roomId).emit('receive_reaction', { messageId, emoji, senderId: socket.id });
    });

    // ─── SKIP / NEXT ─────────────────────────────────────────────

    socket.on('skip', () => {
      const result = leaveRoom(socket.id);
      if (result) {
        const { roomId, partnerId } = result;
        logDebug('[MATCH DESTROYED]', { roomId, triggerSocketId: socket.id, partnerSocketId: partnerId || 'none' });
        
        socket.leave(roomId);

        // Tell partner they were skipped (or release bot username)
        if (partnerId) {
          if (partnerId.startsWith('bot_')) {
            const { releaseUsername } = require('./username');
            releaseUsername(partnerId);
          } else {
            io.to(partnerId).emit('partner_skipped');
            logDebug('[PARTNER NOTIFIED]', { partnerSocketId: partnerId, event: 'partner_skipped' });
            io.sockets.sockets.get(partnerId)?.leave(roomId);
          }
        }
        socket.emit('skipped_ok');
        console.log(`⏭ ${socket.id} skipped in room ${roomId}`);
      }
    });

    // ─── REPORTING ───────────────────────────────────────────────

    socket.on('report_user', ({ reason } = {}) => {
      const userRoomInfo = getUserRoom(socket.id);
      if (!userRoomInfo) return;
      const { room } = userRoomInfo;
      const partnerSocketId = room.users.find(id => id !== socket.id);
      if (!partnerSocketId) return;
      const partnerSocket = io.sockets.sockets.get(partnerSocketId);
      if (partnerSocket) {
        const partnerIp = partnerSocket.handshake.headers['x-forwarded-for'] || partnerSocket.handshake.address;
        reportUser(userIp, partnerIp, reason || 'User reported from frontend');
      }
    });

    // ─── SOCIAL: FRIEND REQUESTS ──────────────────────────────────

    socket.on('send_vhomie_request', async ({ receiverUserId } = {}) => {
      const senderId = connectedUsers.get(socket.id);
      if (!senderId) return socket.emit('vhomie_request_error', { message: 'Not registered. Refresh and try again.' });
      if (senderId === receiverUserId) return;

      try {
        const req = await socialController.sendFriendRequest(senderId, receiverUserId);
        
        const sender = await socialController.getUserProfile(senderId);
        console.log(`💌 VHOMIE request: ${sender.username} → ${receiverUserId}`);

        // Ack to sender
        socket.emit('vhomie_request_sent', { requestId: req._id });

        // Deliver to receiver
        io.to(`user:${receiverUserId}`).emit('vhomie_request_received', {
          requestId: req._id,
          senderId,
          senderUsername: sender.username
        });

        const unreadCount = await socialController.getUnreadNotificationCount(receiverUserId);
        io.to(`user:${receiverUserId}`).emit('notification', {
          type: 'friend_request',
          content: `✨ ${sender.username} wants to be your VHOMIE`,
          unreadCount
        });
      } catch (err) {
        socket.emit('vhomie_request_error', { message: err.message });
      }
    });

    socket.on('respond_vhomie_request', async ({ requestId, action } = {}) => {
      const responderId = connectedUsers.get(socket.id);
      if (!responderId) return;

      try {
        if (action === 'accept') {
          // get the pending requests to find sender
          const requests = await socialController.getPendingRequests(responderId);
          const reqInfo = requests.find(r => r.id.toString() === requestId);
          if (!reqInfo) return;

          await socialController.acceptFriendRequest(reqInfo.senderId, responderId);
          console.log(`🤝 VHOMIE accepted: ${reqInfo.senderUsername} ↔ Responder`);

          const responderUser = await socialController.getUserProfile(responderId);

          // Notify both parties
          socket.emit('vhomie_request_accepted', {
            requestId,
            partnerId: reqInfo.senderId,
            partnerUsername: reqInfo.senderUsername
          });

          io.to(`user:${reqInfo.senderId}`).emit('vhomie_request_accepted', {
            requestId,
            partnerId: responderId,
            partnerUsername: responderUser.username
          });

          const unreadCount = await socialController.getUnreadNotificationCount(reqInfo.senderId);
          io.to(`user:${reqInfo.senderId}`).emit('notification', {
            type: 'request_accepted',
            content: `🎉 ${responderUser.username} accepted your VHOMIE request!`,
            unreadCount
          });
        } else if (action === 'reject') {
          const requests = await socialController.getPendingRequests(responderId);
          const reqInfo = requests.find(r => r.id.toString() === requestId);
          if (reqInfo) {
            await socialController.rejectFriendRequest(reqInfo.senderId, responderId);
            socket.emit('vhomie_request_rejected', { requestId });
            io.to(`user:${reqInfo.senderId}`).emit('vhomie_request_rejected', { requestId });
          }
        }
      } catch (err) {
        console.error('Respond request error:', err);
      }
    });

    socket.on('timeout_vhomie_request', ({ requestId } = {}) => {
      const req = social.getFriendRequest(requestId);
      if (!req) return;
      const responderUser = social.getUserBySocket(socket.id);
      if (!responderUser || req.receiverId !== responderUser.userId) return;
      social.expireFriendRequest(requestId);
      // Request now lives in the Requests inbox as 'expired'
      console.log(`⏱  VHOMIE request expired: ${requestId}`);
    });

    // ─── SOCIAL: VHOMIES PRIVATE CHAT ────────────────────────────

    socket.on('open_vhomie_chat', async ({ partnerUserId } = {}) => {
      const myUserId = connectedUsers.get(socket.id);
      if (!myUserId) return;

      const vhomies = await socialController.getVhomies(myUserId);
      if (!vhomies.find(v => v.userId === partnerUserId)) {
        return socket.emit('vhomie_chat_error', { message: 'Not VHOMIES.' });
      }

      // Sort userIds alphabetically to generate consistent chatId
      const chatId = [myUserId, partnerUserId].sort().join('_');
      socket.join(`chat:${chatId}`);

      const partnerUser = await socialController.getUserProfile(partnerUserId);
      const messages = await socialController.getChatHistory(myUserId, partnerUserId);
      
      const partnerStatus = userStatus.get(partnerUserId);

      socket.emit('vhomie_chat_history', {
        chatId,
        partnerUserId,
        partnerUsername: partnerUser ? partnerUser.username : 'VHOMIE',
        partnerOnline: partnerStatus ? partnerStatus.online : false,
        messages
      });

      // Let the partner know we opened the chat (for "seen" tracking)
      io.to(`user:${partnerUserId}`).emit('vhomie_chat_opened', {
        byUserId: myUserId,
        chatId
      });
    });

    socket.on('vhomie_message', async ({ partnerUserId, content, messageType } = {}) => {
      const myUserId = connectedUsers.get(socket.id);
      if (!myUserId) return;

      if (!content || content.trim().length === 0) return;
      if (content.length > 1000) return;

      const modResult = checkMessage(userIp, content);
      if (!modResult.allowed && !modResult.replaceMessage) return;
      const finalContent = modResult.replaceMessage ? 'Message removed due to policy violation' : content.trim();

      try {
        const msg = await socialController.saveMessage(myUserId, partnerUserId, messageType || 'text', finalContent);
        const myUser = await socialController.getUserProfile(myUserId);

        console.log(`💬 VHOMIE msg: ${myUser.username} → ${partnerUserId}`);

        const msgPayload = {
          id: msg._id,
          senderId: msg.senderId,
          content: msg.content,
          timestamp: msg.createdAt,
          expiresAt: msg.expiresAt,
          viewedAt: msg.viewedAt
        };

        // Echo back to sender's sockets
        io.to(`user:${myUserId}`).emit('vhomie_receive_message', { ...msgPayload, isMine: true });

        // Deliver to partner's sockets
        io.to(`user:${partnerUserId}`).emit('vhomie_receive_message', { ...msgPayload, isMine: false });
        
        // Notify partner if offline (we just send a generic notification through the socket)
        const unreadCount = await socialController.getUnreadNotificationCount(partnerUserId);
        io.to(`user:${partnerUserId}`).emit('notification', {
          type: 'new_message',
          content: `💬 New message from ${myUser.username}`,
          unreadCount
        });
      } catch (err) {
        console.error('Vhomie message error:', err);
      }
    });

    socket.on('vhomie_typing', ({ partnerUserId, isTyping } = {}) => {
      const myUserId = connectedUsers.get(socket.id);
      if (!myUserId) return;
      io.to(`user:${partnerUserId}`).emit('vhomie_partner_typing', {
        isTyping,
        userId: myUserId
      });
    });

    socket.on('vhomie_message_viewed', async ({ messageId } = {}) => {
      const myUserId = connectedUsers.get(socket.id);
      if (!myUserId) return;

      try {
        const msg = await socialController.markMessageAsSeen(messageId);
        if (!msg) return;

        console.log(`👁  Message viewed: ${messageId} — expires at ${msg.expiresAt.toISOString()}`);

        // Notify both users of the expiry timestamp
        io.to(`user:${msg.chatId.split('_')[0]}`).emit('vhomie_message_expiry', { messageId, expiresAt: msg.expiresAt });
        io.to(`user:${msg.chatId.split('_')[1]}`).emit('vhomie_message_expiry', { messageId, expiresAt: msg.expiresAt });
      } catch (err) {
        console.error('Message viewed error:', err);
      }
    });

    socket.on('leave_vhomie_chat', ({ chatId } = {}) => {
      socket.leave(`chat:${chatId}`);
    });

    // ─── SOCIAL: NOTIFICATIONS ───────────────────────────────────

    socket.on('get_notifications', async ({ userId } = {}) => {
      if (!userId) return;
      const notifs = await socialController.getNotifications(userId);
      const unreadCount = await socialController.getUnreadNotificationCount(userId);
      socket.emit('notifications', {
        notifications: notifs,
        unreadCount
      });
    });

    socket.on('mark_notifications_read', async ({ userId } = {}) => {
      if (!userId) return;
      await socialController.markNotificationsRead(userId);
      socket.emit('notifications_read');
    });

    socket.on('get_profile', async ({ userId } = {}) => {
      if (!userId) return;
      try {
        const user = await socialController.getUserProfile(userId);
        const vhomies = await socialController.getVhomies(userId);
        const pendingRequests = await socialController.getPendingRequests(userId);
        const unreadCount = await socialController.getUnreadNotificationCount(userId);
        
        socket.emit('profile_data', {
          user,
          vhomies,
          pendingRequests,
          unreadCount
        });
      } catch (err) {
        console.error('get_profile error:', err);
      }
    });

    // ─── DISCONNECT ──────────────────────────────────────────────

    socket.on('disconnect', async () => {
      const userId = connectedUsers.get(socket.id) || 'none';
      const username = getUsername(socket.id) || 'unknown';
      logDebug('[SOCKET DISCONNECT]', { socketId: socket.id, userId, username });

      const offlineUserId = connectedUsers.get(socket.id);

      // Grace period: If user is in an active non-bot room, preserve it temporarily
      const roomInfo = getUserRoom(socket.id);
      if (roomInfo && roomInfo.room && !roomInfo.room.isBotRoom) {
        const { roomId, room } = roomInfo;
        const partnerId = room.users.find(id => id !== socket.id);

        startGracePeriod(socket.id, roomId, partnerId, {
          userId: offlineUserId,
          username,
          mood: room.mood,
          mode: room.mode
        });

        // Notify partner that user is temporarily disconnected (not permanently gone)
        if (partnerId && !partnerId.startsWith('bot_')) {
          io.to(partnerId).emit('partner_temporarily_disconnected', {
            gracePeriodMs: GRACE_PERIOD_MS
          });
        }

        // Remove from queue but DON'T destroy the room yet
        const timer = matchmakingTimers.get(socket.id);
        if (timer) {
          clearTimeout(timer);
          matchmakingTimers.delete(socket.id);
        }
        removeFromQueue(socket.id);
        releaseUsername(socket.id);
        connectedUsers.delete(socket.id);
      } else {
        // No active room or bot room — clean up immediately
        _cleanupSocket(socket.id);
      }

      // Handle social presence (VHOMIE online/offline notifications)
      if (offlineUserId) {
        setTimeout(async () => {
          const hasOtherSockets = Array.from(connectedUsers.values()).includes(offlineUserId);
          if (!hasOtherSockets) {
            userStatus.set(offlineUserId, { online: false, lastSeen: Date.now() });
            try {
              const vhomies = await socialController.getVhomies(offlineUserId);
              for (const vh of vhomies) {
                io.to(`user:${vh.userId}`).emit('vhomie_offline', {
                  userId: offlineUserId,
                  lastSeen: Date.now()
                });
              }
            } catch(e) {}
          }
        }, 3000);
      }

      console.log(`❌ User disconnected cleanup finished: ${socket.id}`);
    });

    // ─── ADMIN / DEBUG ───────────────────────────────────────────

    socket.on('get_stats', () => {
      socket.emit('stats', getStats());
    });
  });
};
