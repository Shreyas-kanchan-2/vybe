const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema({
  userId: { type: String, required: true }, // The recipient
  type: { type: String, required: true }, // 'request_received', 'request_accepted', 'new_message', etc.
  senderId: { type: String, required: true }, // The user who triggered the notif
  content: { type: String }, // Optional extra text
  read: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

// Indexes for fast unread notifications count and notifications history retrieval
notificationSchema.index({ userId: 1, read: 1 });
notificationSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('Notification', notificationSchema);
