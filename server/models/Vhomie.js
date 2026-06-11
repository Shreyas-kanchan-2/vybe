const mongoose = require('mongoose');

const vhomieSchema = new mongoose.Schema({
  user1: { type: String, required: true }, // User.userId
  user2: { type: String, required: true }, // User.userId
  createdAt: { type: Date, default: Date.now },
});

// Compound index to prevent duplicate friendships
vhomieSchema.index({ user1: 1, user2: 1 }, { unique: true });

// Standalone index for user2 for fast OR queries in socialController
vhomieSchema.index({ user2: 1 });

module.exports = mongoose.model('Vhomie', vhomieSchema);
