const User = require('../models/User');
const FriendRequest = require('../models/FriendRequest');
const Vhomie = require('../models/Vhomie');
const Message = require('../models/Message');
const Notification = require('../models/Notification');

// --- USERS ---
async function findOrCreateUser(userId, defaultUsername, defaultMood) {
  let user = await User.findOne({ userId });
  if (!user) {
    user = new User({ userId, username: defaultUsername, moodPreference: defaultMood });
    await user.save();
  }
  return user;
}

async function getUserProfile(userId) {
  const user = await User.findOne({ userId });
  if (!user) return null;
  const vhomiesCount = await Vhomie.countDocuments({ $or: [{ user1: userId }, { user2: userId }] });
  return {
    username: user.username,
    avatar: user.avatar,
    joinDate: user.joinDate,
    moodPreference: user.moodPreference,
    matchesCount: user.matchesCount,
    vhomiesCount
  };
}

async function updateUserProfile(userId, updates) {
  // Disallow duplicate usernames
  if (updates.username) {
    const existing = await User.findOne({ username: updates.username, userId: { $ne: userId } });
    if (existing) throw new Error('Username already taken');
  }
  return await User.findOneAndUpdate({ userId }, updates, { new: true });
}

// --- FRIEND REQUESTS ---
async function sendFriendRequest(senderId, receiverId) {
  if (senderId === receiverId) throw new Error('Cannot send request to self');

  // Check if they are already VHOMIES
  const existingVhomie = await Vhomie.findOne({
    $or: [
      { user1: senderId, user2: receiverId },
      { user1: receiverId, user2: senderId }
    ]
  });
  if (existingVhomie) throw new Error('Already VHOMIES');

  // Check for existing pending request
  const existingReq = await FriendRequest.findOne({
    senderId, receiverId, status: 'pending'
  });
  if (existingReq) return existingReq;

  const req = new FriendRequest({ senderId, receiverId });
  await req.save();

  // Create notification
  const notif = new Notification({
    userId: receiverId,
    type: 'request_received',
    senderId
  });
  await notif.save();

  return req;
}

async function acceptFriendRequest(senderId, receiverId) {
  const req = await FriendRequest.findOneAndUpdate(
    { senderId, receiverId, status: 'pending' },
    { status: 'accepted' },
    { new: true }
  );
  if (!req) throw new Error('Request not found or not pending');

  // Create Vhomie
  const vhomie = new Vhomie({ user1: senderId, user2: receiverId });
  try {
    await vhomie.save();
  } catch (err) {
    if (err.code !== 11000) throw err; // Ignore duplicate key errors if they are already vhomies
  }

  // Notify sender that their request was accepted
  const notif = new Notification({
    userId: senderId,
    type: 'request_accepted',
    senderId: receiverId
  });
  await notif.save();

  return true;
}

async function rejectFriendRequest(senderId, receiverId) {
  await FriendRequest.findOneAndUpdate(
    { senderId, receiverId, status: 'pending' },
    { status: 'rejected' }
  );
}

async function getPendingRequests(userId) {
  const requests = await FriendRequest.find({ receiverId: userId, status: 'pending' }).sort('-createdAt');
  
  // Populate sender info manually since we don't have refs to ObjectId
  const populated = await Promise.all(requests.map(async req => {
    const sender = await User.findOne({ userId: req.senderId });
    return {
      id: req._id,
      senderId: req.senderId,
      senderUsername: sender ? sender.username : 'Unknown',
      senderAvatar: sender ? sender.avatar : 'V',
      timestamp: req.createdAt
    };
  }));
  return populated;
}

// --- VHOMIES ---
async function getVhomies(userId) {
  const vhomies = await Vhomie.find({
    $or: [{ user1: userId }, { user2: userId }]
  });

  const populated = await Promise.all(vhomies.map(async v => {
    const partnerId = v.user1 === userId ? v.user2 : v.user1;
    const partner = await User.findOne({ userId: partnerId });
    return {
      userId: partnerId,
      username: partner ? partner.username : 'Unknown',
      avatar: partner ? partner.avatar : 'V'
    };
  }));
  
  // Note: Online status is handled by Socket.IO in-memory state
  return populated;
}

// --- MESSAGES ---
function getChatId(u1, u2) {
  return [u1, u2].sort().join('_');
}

async function saveMessage(senderId, receiverId, type, content) {
  const chatId = getChatId(senderId, receiverId);
  const msg = new Message({
    chatId,
    senderId,
    type,
    content
  });
  await msg.save();
  
  // Notification for recipient
  const notif = new Notification({
    userId: receiverId,
    type: 'new_message',
    senderId
  });
  await notif.save();
  
  return msg;
}

async function getChatHistory(user1, user2) {
  const chatId = getChatId(user1, user2);
  const messages = await Message.find({ chatId }).sort('createdAt');
  return messages.map(m => ({
    id: m._id,
    senderId: m.senderId,
    content: m.content,
    timestamp: m.createdAt,
    expiresAt: m.expiresAt,
    viewedAt: m.viewedAt
  }));
}

async function markMessageAsSeen(messageId) {
  const msg = await Message.findById(messageId);
  if (msg && !msg.viewedAt) {
    msg.viewedAt = new Date();
    // Start 24h countdown
    const expires = new Date();
    expires.setHours(expires.getHours() + 24);
    msg.expiresAt = expires;
    await msg.save();
    return msg;
  }
  return null;
}

// --- NOTIFICATIONS ---
async function getUnreadNotificationCount(userId) {
  return await Notification.countDocuments({ userId, read: false });
}

async function getNotifications(userId) {
  const notifs = await Notification.find({ userId }).sort('-createdAt').limit(20);
  // Populate sender info
  return await Promise.all(notifs.map(async n => {
    const sender = await User.findOne({ userId: n.senderId });
    return {
      id: n._id,
      type: n.type,
      senderUsername: sender ? sender.username : 'Unknown',
      senderAvatar: sender ? sender.avatar : 'V',
      timestamp: n.createdAt,
      read: n.read
    };
  }));
}

async function markNotificationsRead(userId) {
  await Notification.updateMany({ userId, read: false }, { read: true });
}

module.exports = {
  findOrCreateUser,
  getUserProfile,
  updateUserProfile,
  sendFriendRequest,
  acceptFriendRequest,
  rejectFriendRequest,
  getPendingRequests,
  getVhomies,
  saveMessage,
  getChatHistory,
  markMessageAsSeen,
  getUnreadNotificationCount,
  getNotifications,
  markNotificationsRead
};
