// moderation.js — Backend-only Safety & Moderation System

// In-memory stores (can be replaced with a database later)
// userStats: IP -> { reportCount: number, isBanned: boolean, banExpiresAt: number, messageTimestamps: number[], lastMessage: string, repeatCount: number }
const userStats = {};
const reportsLog = [];

const BAN_THRESHOLD = 3; // 3 reports or repeated severe violations trigger a ban
const BAN_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours
const RATE_LIMIT_MS = 1000; // 1 second window
const RATE_LIMIT_MAX = 3; // Max 3 messages per second
const MAX_REPEAT_MESSAGES = 4; // Max 4 identical messages in a row

// Simple keyword-based filter (can be expanded or replaced with an AI API)
const BANNED_WORDS = [
  // Obvious profanity/abuse
  'nigger', 'faggot', 'kyou', 'kys', 'kill yourself', 'retard',
  // Sexual/nudity (adjust as needed for the platform)
  'send nudes', 'show boobs', 'show dick', 'cp', 'child porn'
];

// Helper to get or init user stats
function getUserStats(ip) {
  if (!userStats[ip]) {
    userStats[ip] = {
      reportCount: 0,
      isBanned: false,
      banExpiresAt: 0,
      messageTimestamps: [],
      lastMessage: '',
      repeatCount: 0
    };
  }
  return userStats[ip];
}

/**
 * Check if an IP is currently banned.
 */
function isBanned(ip) {
  const stats = getUserStats(ip);
  if (stats.isBanned) {
    if (Date.now() > stats.banExpiresAt) {
      // Ban expired
      stats.isBanned = false;
      stats.reportCount = 0; // Reset reports after ban expires
      console.log(`[Moderation] Ban expired for IP: ${ip}`);
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Ban a user immediately.
 */
function banUser(ip, reason) {
  const stats = getUserStats(ip);
  stats.isBanned = true;
  stats.banExpiresAt = Date.now() + BAN_DURATION_MS;
  console.log(`[Moderation] 🚨 BANNED IP: ${ip} for 24h. Reason: ${reason}`);
}

/**
 * Handle a report from another user.
 */
function reportUser(reporterIp, reportedIp, reason = 'No reason provided') {
  if (!reportedIp) return;

  const stats = getUserStats(reportedIp);
  stats.reportCount += 1;

  reportsLog.push({
    reporterIp,
    reportedIp,
    reason,
    timestamp: Date.now()
  });

  console.log(`[Moderation] 🚩 Report received against IP: ${reportedIp} (Total reports: ${stats.reportCount})`);

  if (stats.reportCount >= BAN_THRESHOLD && !isBanned(reportedIp)) {
    banUser(reportedIp, `Accumulated ${stats.reportCount} reports`);
  }
}

/**
 * Validate an incoming message for spam, rate limits, and banned words.
 * Returns { allowed: boolean, reason?: string, replaceMessage?: boolean }
 */
function checkMessage(ip, message) {
  if (!message) return { allowed: true };

  const stats = getUserStats(ip);
  const now = Date.now();

  // 1. Rate Limiting (Spam Protection)
  stats.messageTimestamps = stats.messageTimestamps.filter(t => now - t < RATE_LIMIT_MS);
  stats.messageTimestamps.push(now);

  if (stats.messageTimestamps.length > RATE_LIMIT_MAX) {
    console.log(`[Moderation] 🛑 Rate limit exceeded for IP: ${ip}`);
    return { allowed: false, reason: 'Rate limit exceeded', replaceMessage: false };
  }

  // 2. Repeated Identical Message Detection (Spam Protection)
  const cleanMsg = message.trim().toLowerCase();
  if (cleanMsg === stats.lastMessage) {
    stats.repeatCount++;
    if (stats.repeatCount >= MAX_REPEAT_MESSAGES) {
      console.log(`[Moderation] 🛑 Auto-blocking IP: ${ip} for spamming identical messages`);
      banUser(ip, 'Spamming identical messages');
      return { allowed: false, reason: 'Spammed identical message', replaceMessage: false };
    }
  } else {
    stats.lastMessage = cleanMsg;
    stats.repeatCount = 0;
  }

  // 3. Keyword Filtering (Abuse/Toxicity/Sexual Content)
  const containsBannedWord = BANNED_WORDS.some(word => {
    const regex = new RegExp(`\\b${word.replace(/\s+/g, '\\s+')}\\b`, 'i');
    return regex.test(cleanMsg);
  });

  if (containsBannedWord) {
    console.log(`[Moderation] ⚠️ Blocked message from IP: ${ip} due to banned words.`);
    return { allowed: false, reason: 'Message removed due to policy violation', replaceMessage: true };
  }

  return { allowed: true };
}

module.exports = {
  isBanned,
  checkMessage,
  reportUser,
  userStats,
  reportsLog
};
