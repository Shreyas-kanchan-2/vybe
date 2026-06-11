const mongoose = require('mongoose');

const messageSchema = new mongoose.Schema({
  chatId: { type: String, required: true }, // Derived from both userIds, e.g., userId1_userId2 (sorted)
  senderId: { type: String, required: true },
  type: { type: String, enum: ['text', 'image', 'video', 'voice'], default: 'text' },
  content: { type: String, required: true }, // Text or URL
  viewedAt: { type: Date, default: null },
  expiresAt: { type: Date, default: null }, // Set this to viewedAt + 24h when viewed
  createdAt: { type: Date, default: Date.now },
});

// TTL index to automatically delete messages when expiresAt is reached
messageSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Compound index for fast chat history retrieval
messageSchema.index({ chatId: 1, createdAt: 1 });

module.exports = mongoose.model('Message', messageSchema);
