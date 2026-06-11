// mock_stranger.js — Simulates a real user searching for a match on all moods
const { io } = require('socket.io-client');

const SERVER_URL = process.env.APP_URL || 'http://localhost:3000';
const MOODS = ['hype', 'lowkey', 'deeptalk', 'silly', '3amfeels', 'boredaf'];

const offlineReplies = [
  "yo", "hey", "sup bro", "kya chal rha", "kuch nhi yaar", "fr?", "wild", "lol", "acha", "hn", "nhi"
];

console.log('🤖 Starting Mock Stranger Client...');

MOODS.forEach(mood => {
  const socket = io(SERVER_URL, { forceNew: true });

  socket.on('connect', () => {
    socket.emit('register_username', { storedUsername: null, mood });
  });

  socket.on('username_assigned', ({ username }) => {
    console.log(`[Stranger] Connected as "${username}" (Mood: ${mood}). Searching...`);
    socket.emit('find_match', { mood, mode: 'text', anonymous: true });
  });

  socket.on('match_found', ({ roomId, partnerUsername }) => {
    console.log(`🎉 [Stranger - ${mood}] Matched with real user "${partnerUsername}" in room ${roomId}`);
    
    // Simulate real conversation responses
    socket.on('receive_message', async (data) => {
      console.log(`[User Msg to Stranger]: "${data.message}"`);
      
      // Delay response like a human (2-4 seconds)
      setTimeout(() => {
        socket.emit('typing', { roomId, isTyping: true });
        
        setTimeout(() => {
          socket.emit('typing', { roomId, isTyping: false });
          const reply = offlineReplies[Math.floor(Math.random() * offlineReplies.length)];
          
          socket.emit('send_message', {
            roomId,
            message: reply,
            anonymous: true,
            id: Math.random().toString(36).substr(2, 9)
          });
          console.log(`[Stranger Replied]: "${reply}"`);
        }, 1500 + Math.random() * 2000);
        
      }, 500 + Math.random() * 1000);
    });
  });

  socket.on('partner_disconnected', () => {
    console.log(`[Stranger - ${mood}] User disconnected. Re-searching...`);
    socket.emit('find_match', { mood, mode: 'text', anonymous: true });
  });

  socket.on('partner_skipped', () => {
    console.log(`[Stranger - ${mood}] User skipped us. Re-searching...`);
    socket.emit('find_match', { mood, mode: 'text', anonymous: true });
  });
});
