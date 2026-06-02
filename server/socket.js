// socket.js — All Socket.io events

const { joinQueue, removeFromQueue, getUserRoom, leaveRoom, getStats, activeRooms } = require('./matchmaking');
const { isBanned, checkMessage, reportUser } = require('./moderation');
const { registerUsername, regenerateUsername, releaseUsername, getUsername } = require('./username');
const { setRecipient } = require('./mediaStore');

module.exports = function setupSockets(io) {

  io.on('connection', (socket) => {
    const userIp = socket.handshake.headers['x-forwarded-for'] || socket.handshake.address;
    console.log(`✅ User connected: ${socket.id} (IP: ${userIp})`);

    // Prevent socket errors from crashing the server
    socket.on('error', (err) => {
      console.error(`Socket error for ${socket.id}:`, err);
    });

    // ─── USERNAME ──────────────────────────────────────────────────

    // Client sends stored username from localStorage (or null if first visit)
    // { storedUsername: string|null, mood: string|null }
    socket.on('register_username', ({ storedUsername, mood } = {}) => {
      const name = registerUsername(socket.id, storedUsername, mood);
      socket.emit('username_assigned', { username: name });
      console.log(`🏷️  Username assigned: ${name} → ${socket.id}`);
    });

    // Client requests a new username (Regenerate button)
    // { mood: string|null }
    socket.on('regenerate_username', ({ mood } = {}) => {
      const name = regenerateUsername(socket.id, mood);
      socket.emit('username_assigned', { username: name });
      console.log(`🔄 Username regenerated: ${name} → ${socket.id}`);
    });

    // ─── MATCHMAKING ─────────────────────────────────────────────

    // Client sends: { mood, mode, anonymous }
    // mood: 'hype' | 'lowkey' | 'deeptalk' | 'silly' | '3amfeels' | 'boredaf'
    // mode: 'text' | 'voice' | 'video'
    // anonymous: true | false
    socket.on('find_match', ({ mood, mode, anonymous }) => {
      console.log(`🔍 ${socket.id} looking for match | mood:${mood} mode:${mode}`);

      if (isBanned(userIp)) {
        console.log(`🚫 Banned user ${userIp} tried to find a match.`);
        // Emit waiting to pretend it's working so we don't break frontend
        socket.emit('waiting', { mood, mode });
        return;
      }

      const result = joinQueue(socket.id, mood, mode, anonymous);

      if (result) {
        // Match found — notify both users
        const { roomId, partnerId, partnerAnon } = result;

        // Resolve both usernames to include in match_found
        const myUsername      = getUsername(socket.id);
        const partnerUsername = getUsername(partnerId);

        // Join the socket room
        socket.join(roomId);
        io.sockets.sockets.get(partnerId)?.join(roomId);

        // Tell both they're matched
        socket.emit('match_found', {
          roomId,
          mood,
          mode,
          isInitiator: false, // partner is initiator for WebRTC
          partnerAnonymous: partnerAnon,
          yourUsername: myUsername,
          partnerUsername
        });

        io.to(partnerId).emit('match_found', {
          roomId,
          mood,
          mode,
          isInitiator: true, // this user starts the WebRTC offer
          partnerAnonymous: anonymous,
          yourUsername: partnerUsername,
          partnerUsername: myUsername
        });

        console.log(`🎉 Match! Room: ${roomId} | ${socket.id} (${myUsername}) ↔ ${partnerId} (${partnerUsername})`);
      } else {
        // Waiting for a match
        socket.emit('waiting', { mood, mode });
        console.log(`⏳ ${socket.id} waiting for match...`);
      }
    });

    // Cancel search
    socket.on('cancel_search', () => {
      removeFromQueue(socket.id);
      socket.emit('search_cancelled');
      console.log(`❌ ${socket.id} cancelled search`);
    });

    // ─── TEXT CHAT ────────────────────────────────────────────────

    // Client sends: { roomId, message, anonymous, id, replyTo, media }
    socket.on('send_message', ({ roomId, message, anonymous, id, replyTo, media }) => {
      // Allow empty message text if media is present
      if ((!message || message.trim().length === 0) && !media) return;
      if (message && message.length > 500) return; // limit message size

      let processedMessage = message ? message.trim() : '';

      if (processedMessage) {
        const modResult = checkMessage(userIp, processedMessage);
        if (!modResult.allowed) {
          if (modResult.replaceMessage) {
            processedMessage = "Message removed due to policy violation";
          } else {
            // If not replacing (e.g. rate limited/spam), just drop the message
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
        media // { id, type, viewOnce, nsfw, thumbnail }
      };

      // If this is a viewOnce media message, record who the recipient is
      // so the server can enforce sender-cannot-view and single-view rules.
      if (media && media.viewOnce && media.id) {
        const roomInfo = getUserRoom(socket.id);
        if (roomInfo) {
          const partnerSocketId = roomInfo.room.users.find(uid => uid !== socket.id);
          if (partnerSocketId) {
            setRecipient(media.id, partnerSocketId);
          }
        }
      }

      // Send to everyone in room except sender
      socket.to(roomId).emit('receive_message', data);
    });

    // Real-time View Once Media tracking: Notifies sender when recipient opened media
    socket.on('media_opened', ({ roomId, mediaId }) => {
      socket.to(roomId).emit('media_opened', { mediaId });
    });

    // Real-time View Once Media tracking: Notifies sender when recipient took screenshot
    socket.on('media_screenshot', ({ roomId, mediaId }) => {
      socket.to(roomId).emit('media_screenshot', { mediaId });
    });

    // Typing indicator
    socket.on('typing', ({ roomId, isTyping }) => {
      socket.to(roomId).emit('partner_typing', { isTyping });
    });

    // ─── WEBRTC SIGNALING (Voice/Video) ──────────────────────────

    // SDP Offer (from initiator)
    socket.on('webrtc_offer', ({ roomId, offer }) => {
      socket.to(roomId).emit('webrtc_offer', { offer, senderId: socket.id });
    });

    // SDP Answer (from non-initiator)
    socket.on('webrtc_answer', ({ roomId, answer }) => {
      socket.to(roomId).emit('webrtc_answer', { answer, senderId: socket.id });
    });

    // ICE Candidate (both sides)
    socket.on('webrtc_ice', ({ roomId, candidate }) => {
      socket.to(roomId).emit('webrtc_ice', { candidate, senderId: socket.id });
    });

    // ─── REACTIONS ───────────────────────────────────────────────

    socket.on('send_reaction', ({ roomId, messageId, emoji }) => {
      socket.to(roomId).emit('receive_reaction', { messageId, emoji, senderId: socket.id });
    });

    // ─── SKIP / NEXT ─────────────────────────────────────────────

    socket.on('skip', () => {
      const result = leaveRoom(socket.id);
      if (result) {
        const { roomId, partnerId } = result;
        socket.leave(roomId);

        // Tell partner they were skipped
        if (partnerId) {
          io.to(partnerId).emit('partner_skipped');
          io.sockets.sockets.get(partnerId)?.leave(roomId);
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

    // ─── DISCONNECT ──────────────────────────────────────────────

    socket.on('disconnect', () => {
      console.log(`❌ User disconnected: ${socket.id}`);

      // Free the username back into the pool
      releaseUsername(socket.id);

      // Remove from queue if waiting
      removeFromQueue(socket.id);

      // Notify partner if in a room
      const result = leaveRoom(socket.id);
      if (result) {
        const { roomId, partnerId } = result;
        if (partnerId) {
          io.to(partnerId).emit('partner_disconnected');
          io.sockets.sockets.get(partnerId)?.leave(roomId);
        }
      }
    });

    // ─── ADMIN / DEBUG ───────────────────────────────────────────

    socket.on('get_stats', () => {
      socket.emit('stats', getStats());
    });
  });
};
