const mongoose = require('mongoose');

const friendRequestSchema = new mongoose.Schema({
  senderId: { type: String, required: true }, // refers to User.userId
  receiverId: { type: String, required: true }, // refers to User.userId
  status: { type: String, enum: ['pending', 'accepted', 'rejected', 'expired'], default: 'pending' },
  createdAt: { type: Date, default: Date.now },
});

// Prevent duplicate requests
friendRequestSchema.index({ senderId: 1, receiverId: 1 }, { unique: true });

module.exports = mongoose.model('FriendRequest', friendRequestSchema);
