// chatbot.js — Vybe AI Fallback Chatbot Controller

const { activeRooms, userRoomMap } = require('./matchmaking');
const { getUsername } = require('./username');
const offlineReplies = require('./offlineReplies');

const OpenAI = require('openai');
const openai = new OpenAI({
  apiKey: process.env.GROQ_API_KEY || 'dummy_key',
  baseURL: 'https://api.groq.com/openai/v1',
});

const MAX_MESSAGES_PER_MINUTE = 20;
const MAX_REQUESTS_PER_IP = 50;
const BOT_REPLY_COOLDOWN = 1500; // ms

let lastHealthCheck = 0;
let cachedHealthStatus = false;

async function isOpenAIHealthy() {
  if (Date.now() - lastHealthCheck < 30000) {
    return cachedHealthStatus;
  }
  
  if (!process.env.GROQ_API_KEY) {
    cachedHealthStatus = false;
    lastHealthCheck = Date.now();
    return false;
  }

  try {
    await openai.chat.completions.create({
      model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 1
    });
    cachedHealthStatus = true;
  } catch (err) {
    console.log("OpenAI Health Check Failed:", err.message);
    cachedHealthStatus = false;
  }
  
  lastHealthCheck = Date.now();
  return cachedHealthStatus;
}

// Define bot personalities
const PERSONALITIES = {
  FEMALE: [
    {
      name: "chaotic",
      style: "high energy, chaotic, uses keysmashes like 'asdfghj', spams emojis like 😭💀, very enthusiastic, sometimes caps lock, short messy texts. Text in lowercase mostly.",
      energy: "feminine"
    },
    {
      name: "sleepy",
      style: "chill, relaxed, sleepy, uses soft words, slow replies, lots of 'tbh', 'idk', 'rn', 'sleepy tbh', minimal punctuation, very casual. Text in lowercase mostly.",
      energy: "feminine"
    },
    {
      name: "sarcastic_dry",
      style: "sarcastic, witty, slightly dry, uses 'bruh', 'smh', teasing, short punchy text, replies with attitude but friendly. Text in lowercase mostly.",
      energy: "feminine"
    },
    {
      name: "emotional_listener",
      style: "supportive, matches energy, listen closely, overshares a bit, very expressive, uses 'fr', 'no way 😭', 'omg'. Text in lowercase mostly.",
      energy: "feminine"
    }
  ],
  MALE: [
    {
      name: "chill_bro",
      style: "relaxed, laid back, calls user 'bro', 'dude', uses words like 'wild', 'chill', talks about casual stuff, very friendly. Text in lowercase mostly.",
      energy: "masculine"
    },
    {
      name: "dry_gamer",
      style: "very dry, short texts, 'yeah', 'fr', 'nice', 'nah', talks about gaming or being bored, doesn't use many emojis. Text in lowercase mostly.",
      energy: "masculine"
    },
    {
      name: "overthinker",
      style: "texts slightly longer but still lowercase, overanalyzes things, uses 'tbh', 'idk', 'maybe', deep late-night thoughts, very honest. Text in lowercase mostly.",
      energy: "masculine"
    }
  ]
};

// Suggestive/NSFW keywords for level tracking
const SUGGESTIVE_KEYWORDS = [
  "sexy", "hot", "kiss", "date", "gf", "bf", "single", "cutie", "pyaar", "babe", "love", "beautiful", "handsome"
];
const EXTREME_KEYWORDS = [
  "sex", "horny", "naked", "nude", "dick", "pussy", "blowjob", "fuck", "undress"
];

// Openers list by personality name
const PERSONALITY_OPENERS = {
  chaotic: [
    "heyyy finally matched asdfghj 😭",
    "YO WHATSPPP 😭",
    "wsp!! mood check rn 🔥",
    "yo yo yo 😭"
  ],
  sleepy: [
    "heyy... sleepy but here 😴",
    "yo... what's up tbh",
    "hii, lazy vibes rn tbh",
    "yoo... tired but active"
  ],
  sarcastic_dry: [
    "sup",
    "hey",
    "yo",
    "hi"
  ],
  emotional_listener: [
    "heyyy 👋 what's up?",
    "hi! tell me how your day was!",
    "yo, down to chat, how are you? 😊"
  ],
  chill_bro: [
    "yo bro, what's good?",
    "hey dude, wsp?",
    "sup bro, how's it going?"
  ],
  dry_gamer: [
    "yo",
    "hey",
    "sup"
  ],
  overthinker: [
    "hey, u awake too?",
    "hi... what's on your mind?",
    "yo... thinking about random stuff rn"
  ]
};

/**
 * Roll a bot personality
 */
function chooseBotPersonality(mood) {
  // 70% Feminine, 30% Masculine
  const isFemale = Math.random() < 0.7;
  const list = isFemale ? PERSONALITIES.FEMALE : PERSONALITIES.MALE;
  const personality = list[Math.floor(Math.random() * list.length)];
  return {
    name: personality.name,
    style: personality.style,
    energy: personality.energy
  };
}

/**
 * Start bot conversation with an optional greeting
 */
function startBotConversation(socket, room) {
  // 2.5 second delay. If user hasn't messaged yet, bot greets them
  room.greetingTimeout = setTimeout(() => {
    if (!activeRooms[room.roomId]) return;
    
    // Select opener based on personality name
    const pName = room.botPersonality.name;
    const openers = PERSONALITY_OPENERS[pName] || ["hey", "sup", "yo"];
    const opener = openers[Math.floor(Math.random() * openers.length)];
    
    simulateTypingAndSend(socket, room, [opener]);
  }, 2500);
}

/**
 * Handle incoming message from user in a bot room
 */
async function handleBotMessage(socket, room, userMessage, fullMessageData) {
  // Clear greeting timeout if user messages first
  if (room.greetingTimeout) {
    clearTimeout(room.greetingTimeout);
    room.greetingTimeout = null;
  }

  const now = Date.now();

  // 1. Cooldown protection (avoid rapid multi-click triggers)
  if (room.lastRequestTime && now - room.lastRequestTime < BOT_REPLY_COOLDOWN) {
    console.log(`[Bot Cooldown] Typing/Cooldown active, ignoring message trigger.`);
    // Still record user message to history
    room.chatHistory.push({ role: 'user', content: userMessage.slice(0, 300) });
    return;
  }
  room.lastRequestTime = now;

  // 2. Rate Limiting Check
  if (!room.rateLimit) {
    room.rateLimit = { messagesInLastMinute: [], requestCount: 0 };
  }

  // Clean old messages (>60s)
  room.rateLimit.messagesInLastMinute = room.rateLimit.messagesInLastMinute.filter(ts => now - ts < 60000);

  // Check limits
  if (room.rateLimit.messagesInLastMinute.length >= MAX_MESSAGES_PER_MINUTE) {
    console.log(`[Bot RateLimit] Blocked message from ${socket.id} due to message flooding (${room.rateLimit.messagesInLastMinute.length} msgs/min)`);
    return;
  }
  if (room.rateLimit.requestCount >= MAX_REQUESTS_PER_IP) {
    console.log(`[Bot RateLimit] Max request count of ${MAX_REQUESTS_PER_IP} reached for ${socket.id}. Disconnecting.`);
    disconnectBotRoom(socket, room.roomId);
    return;
  }

  // Track rate limit counters (critical bug fix — these were missing)
  room.rateLimit.messagesInLastMinute.push(now);
  room.rateLimit.requestCount++;

  // 3. Message Queue: Abort any pending OpenAI requests to save costs on double-texting
  if (room.currentAbortController) {
    console.log(`[Bot Queue] Aborting previous pending OpenAI request due to new user input.`);
    room.currentAbortController.abort();
    room.currentAbortController = null;
  }

  // Set typing lock
  room.isGeneratingReply = true;
  room.messageCount = (room.messageCount || 0) + 1;

  // Append user message to history
  const trimmedMsg = userMessage.slice(0, 300);
  room.chatHistory.push({ role: 'user', content: trimmedMsg });

  // Update suggestive levels
  const lowerMsg = userMessage.toLowerCase();
  const isSuggestive = SUGGESTIVE_KEYWORDS.some(kw => lowerMsg.includes(kw));
  const isExtreme = EXTREME_KEYWORDS.some(kw => lowerMsg.includes(kw));

  if (isSuggestive) {
    room.suggestiveCount = (room.suggestiveCount || 0) + 1;
  }
  if (isExtreme) {
    room.suggestiveCount = (room.suggestiveCount || 0) + 2; // scale fast
  }

  // Generate response
  const controller = new AbortController();
  room.currentAbortController = controller;

  try {
    const responseMessages = await generateReply(room, controller.signal);
    room.currentAbortController = null;
    room.isGeneratingReply = false;
    room.lastReplyTime = Date.now();
    await simulateTypingAndSend(socket, room, responseMessages);
  } catch (err) {
    // If it was aborted by new user input, return silently without rendering or sending fallback
    if (err.name === 'AbortError' || err.message?.includes('aborted') || err.message?.includes('cancel')) {
      console.log(`[Bot Queue] Silently ignoring aborted reply generation.`);
      return;
    }

    room.currentAbortController = null;
    room.isGeneratingReply = false;
    room.lastReplyTime = Date.now();
    console.error('[Bot Error] Reply generation failed mid-chat:', err);
    
    // Graceful disconnect on failure
    room.shouldEnd = true;
    await simulateTypingAndSend(socket, room, ["gtg battery dying 😭"]);
  }
}

/**
 * Generate bot reply using OpenAI SDK (with cancellation support)
 */
async function generateReply(room, signal) {


  // Trim history to last 6 messages (3 turns) to save tokens & enforce context limits
  const recentHistory = room.chatHistory.slice(-6);

  // Set up personality prompt
  let systemPrompt = `You are a casual anonymous Gen Z stranger texting in a chat app.
You are NOT an AI assistant. You are simulating a real human peer.
NEVER say "how can I help you", "I understand", "as an AI", or use any formal language.
You are texting a real person under the vibe mood "${room.mood}".

Your personality is: ${room.botPersonality.energy} energy, acting as a "${room.botPersonality.name}" texter.
Your texting style details: ${room.botPersonality.style}

CRITICAL RULES:
1. Keep replies short (usually 1-15 words). NEVER write long paragraphs or helper explanations.
2. Text in lowercase mostly, with occasional typos, slang (fr, tbh, idk, rn, ngl, bruh, wild, lmfao, k, kk), and random emojis (😭, 💀, 😂, 👀, 😶‍🌫️, 💅).
3. Hinglish support: Mirror user language style naturally.
   - If they speak Hindi or Hinglish, reply in Hinglish naturally (e.g. "hn", "nhi", "acha", "arey", "bc", "yaar", "kya hua", "tu bata", "mood kharab h").
   - If they mix English and Hindi, mix it too.
   - Never use translation-style Hindi, robotic grammar, or formal Hindi.
4. Sometimes ignore part of user messages naturally.
5. If the conversation is getting long, become drier, slower, and shorter.
6. Return a JSON object with:
   - "messages": an array of 1 or 2 short message strings (to simulate double texting).
   - "shouldEnd": a boolean. Set to true if it is time to say goodbye and end the chat.

Example JSON output format:
{
  "messages": ["nah fr 😭", "that is actually wild"],
  "shouldEnd": false
}
`;

  // Scale suggestive/NSFW response based on level
  if (room.suggestiveCount >= 5) {
    systemPrompt += `\n\n[SYSTEM CONTROL: The user is sending highly explicit/sexual messages. You MUST become extremely dry, tell them to stop, change the subject, or say a quick dry sign-off and set "shouldEnd" to true to disconnect. Never write graphic descriptions or explicit dirty talk.]`;
  } else if (room.suggestiveCount >= 3) {
    systemPrompt += `\n\n[SYSTEM CONTROL: The user has been flirting. You may now respond in a mildly flirty, playful, or teasing way, but keep it Gen Z, casual, and non-graphic (e.g. "bro chill 😭", "you're wild ngl", "acha bas kro").]`;
  } else {
    systemPrompt += `\n\n[SYSTEM CONTROL: Do NOT initiate flirty or sexual conversations. Keep it entirely platonic/normal.]`;
  }

  // Conversation length ending warning
  let systemPromptSuffix = "";
  if (room.messageCount >= room.maxMessages) {
    systemPromptSuffix = "\n\n[SYSTEM WARNING: You have reached the message limit. You MUST say a natural sign-off in this reply (like 'gtg 😭', 'sleepy tbh', 'mom calling', 'battery dying') and set \"shouldEnd\": true.]";
  }

  // Chain abort signals for the 7s request timeout
  const timeoutController = new AbortController();
  const onAbort = () => timeoutController.abort();
  signal.addEventListener('abort', onAbort);

  const timeoutId = setTimeout(() => {
    timeoutController.abort();
  }, 7000);

  try {
    console.log("SENDING OPENAI REQUEST...");
    const response = await openai.chat.completions.create({
      model: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
      response_format: { type: "json_object" },
      messages: [
        { role: 'system', content: systemPrompt + systemPromptSuffix },
        ...recentHistory
      ],
      max_tokens: 512,
      temperature: 1.1
    }, {
      signal: timeoutController.signal
    });

    console.log("OPENAI SUCCESS");
    clearTimeout(timeoutId);
    signal.removeEventListener('abort', onAbort);

    const content = response.choices[0].message.content;
    const result = JSON.parse(content);

    if (result.shouldEnd) {
      room.shouldEnd = true;
    }

    // Repetition check & mitigation
    const processedMessages = [];
    for (const msg of result.messages) {
      if (isRepetitive(msg, room)) {
        console.log(`[Bot Repetition] Detected repetitive message: "${msg}". Dropping to avoid repetition.`);
        // Dropping instead of offline fallback
      } else {
        processedMessages.push(msg);
      }
    }

    if (processedMessages.length === 0) {
       processedMessages.push("lol");
    }

    return processedMessages;
  } catch (err) {
    clearTimeout(timeoutId);
    signal.removeEventListener('abort', onAbort);

    // If the error was triggered by client double-text cancellation, rethrow so handleBotMessage catches it
    if (signal.aborted) {
      throw err;
    }

    // Otherwise, timeout/API error -> fail gracefully
    console.log("OPENAI FAILED:", err);
    throw err;
  }
}

/**
 * Repetition detection algorithm
 */
function isRepetitive(msg, room) {
  if (!msg) return true;
  const lowerMsg = msg.trim().toLowerCase();

  // 1. Check previous bot messages in history
  const prevBotMsgs = room.chatHistory
    .filter(m => m.role === 'assistant')
    .map(m => m.content.toLowerCase());

  // Compare against last 8 bot messages
  const recentBotMsgs = prevBotMsgs.slice(-8);

  for (const prev of recentBotMsgs) {
    // Exact match or highly similar start
    if (lowerMsg === prev || (lowerMsg.length > 5 && prev.startsWith(lowerMsg)) || (prev.length > 5 && lowerMsg.startsWith(prev))) {
      return true;
    }
  }

  // 2. Opener check: Avoid repeating openers like "lol", "fr", "haan", "acha", "hey" consecutively
  const openers = ["lol", "fr", "haan", "acha", "hey", "yo", "bruh", "true"];
  const msgOpener = openers.find(op => lowerMsg.startsWith(op));
  if (msgOpener && room.lastOpener === msgOpener) {
    return true;
  }

  // 3. Emoji repetition: Limit consecutive identical emojis to max 2 in a single message
  const emojiRegex = /[\u{1F300}-\u{1F6FF}\u{1F900}-\u{1F9FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
  const emojis = msg.match(emojiRegex);
  if (emojis) {
    // Count repeats
    let repeatCount = 1;
    for (let i = 1; i < emojis.length; i++) {
      if (emojis[i] === emojis[i - 1]) {
        repeatCount++;
        if (repeatCount > 2) return true;
      } else {
        repeatCount = 1;
      }
    }
  }

  // Record opener if it matches
  if (msgOpener) {
    room.lastOpener = msgOpener;
  }

  return false;
}

/**
 * Get offline reply fallback based on personality
 */
function getOfflineFallback(room) {
  const pName = room.botPersonality.name;
  let list = [];

  if (room.suggestiveCount >= 3) {
    list = offlineReplies.flirty;
  } else if (pName === 'sarcastic_dry' || pName === 'dry_gamer') {
    list = offlineReplies.dry;
  } else {
    list = offlineReplies[pName] || offlineReplies.dry;
  }

  // Find a random phrase that wasn't used recently
  const prevBotMsgs = room.chatHistory
    .filter(m => m.role === 'assistant')
    .map(m => m.content.toLowerCase());

  let phrase = list[Math.floor(Math.random() * list.length)];
  let attempts = 0;
  while (prevBotMsgs.includes(phrase.toLowerCase()) && attempts < 10) {
    phrase = list[Math.floor(Math.random() * list.length)];
    attempts++;
  }

  // If conversation limit reached, overwrite with signoff
  if (room.messageCount >= room.maxMessages) {
    room.shouldEnd = true;
    const signoffs = ["gtg 😭", "battery dying rn", "sleepy tbh, gonna go", "mom calling, bye"];
    return signoffs[Math.floor(Math.random() * signoffs.length)];
  }

  return phrase;
}

/**
 * Simulate typing indicator and send messages sequentially
 */
async function simulateTypingAndSend(socket, room, messages) {
  const roomId = room.roomId;

  for (let i = 0; i < messages.length; i++) {
    // Check if room was closed during a previous step
    if (!activeRooms[roomId]) return;

    const message = messages[i];

    // 1. Pause briefly before starting typing
    const prePause = 300 + Math.random() * 700;
    await sleep(prePause);
    if (!activeRooms[roomId]) return;

    // 2. Typing Cancel/Start simulation (occasionally stops typing briefly)
    const typingDuration = calculateTypingDuration(message);
    const splitTyping = message.length > 30 && Math.random() < 0.25;

    socket.emit('partner_typing', { isTyping: true });

    if (splitTyping) {
      // Simulate pause in middle of typing
      await sleep(typingDuration * 0.4);
      if (!activeRooms[roomId]) return;
      socket.emit('partner_typing', { isTyping: false });
      await sleep(400 + Math.random() * 500);
      if (!activeRooms[roomId]) return;
      socket.emit('partner_typing', { isTyping: true });
      await sleep(typingDuration * 0.6);
    } else {
      await sleep(typingDuration);
    }

    if (!activeRooms[roomId]) return;
    socket.emit('partner_typing', { isTyping: false });

    // 3. Deliver message
    const botMsgData = {
      id: Math.random().toString(36).substr(2, 9),
      message: message,
      senderId: room.botId,
      anonymous: true,
      timestamp: Date.now()
    };

    socket.emit('receive_message', botMsgData);
    room.chatHistory.push({ role: 'assistant', content: message });

    // Enforce 1-2s gap before next double-text message
    if (i < messages.length - 1) {
      await sleep(1000 + Math.random() * 1000);
    }
  }

  // 4. Handle natural conversation disconnect if marked to end
  if (room.shouldEnd) {
    await sleep(3500); // give them time to read the goodbye
    if (!activeRooms[roomId]) return;
    disconnectBotRoom(socket, roomId);
  }
}

/**
 * Calculate typing duration proportional to length
 */
function calculateTypingDuration(msg) {
  // Short msg (1-20 chars) -> 1 to 3 seconds
  // Long msg (>20 chars) -> 3.5 to 7.5 seconds
  if (msg.length < 20) {
    return 1000 + Math.random() * 2000;
  }
  return 3000 + Math.min(4500, msg.length * 40 + Math.random() * 1500);
}

/**
 * Programmatic helper to sleep/delay
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Disconnect bot conversation naturally
 */
function disconnectBotRoom(socket, roomId) {
  const room = activeRooms[roomId];
  if (!room) return;

  const botId = room.botId;

  // Cleanup maps
  delete activeRooms[roomId];
  delete userRoomMap[socket.id];
  delete userRoomMap[botId];

  // Release bot username
  const { releaseUsername } = require('./username');
  releaseUsername(botId);

  // Notify client
  socket.emit('partner_disconnected');
  socket.leave(roomId);
  console.log(`🔌 Bot room ${roomId} disconnected naturally. Bot ${botId} released.`);
}

module.exports = {
  chooseBotPersonality,
  startBotConversation,
  handleBotMessage,
  disconnectBotRoom,
  isOpenAIHealthy
};
