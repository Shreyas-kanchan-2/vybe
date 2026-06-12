const mongoose = require('mongoose');

const userSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true }, // Cast from _id to String for compatibility
  name: { type: String, default: null },
  username: { type: String, required: true },
  email: { type: String, unique: true, sparse: true, lowercase: true }, // sparse: true allows multiple guests to have null/missing emails
  passwordHash: { type: String, default: null },
  avatar: { type: String, default: 'V' }, // Default VYBE initial avatar
  bio: { type: String, default: '' },
  emailVerified: { type: Boolean, default: false },
  verificationToken: { type: String, default: null },
  createdAt: { type: Date, default: Date.now },
  lastLogin: { type: Date, default: Date.now },
  moodPreference: { type: String, default: 'hype' },
  matchesCount: { type: Number, default: 0 },

  // Profile Setup & Account Management Additions
  profilePicture: { type: String, default: null }, // Store as file path/URL or base64
  profilePictureChangeHistory: { type: [Date], default: [] },
  usernameLastChanged: { type: Date, default: null },
  gender: { type: String, default: '' },
  profileCompletion: { type: Number, default: 0 },
  aiMatchEnabled: { type: Boolean, default: true },
  profileSetupCompleted: { type: Boolean, default: false },
  updatedAt: { type: Date, default: Date.now },
});

userSchema.pre('save', function() {
  this.updatedAt = new Date();
});

// Index for live case-insensitive check-username queries
userSchema.index({ username: 1 });
userSchema.index({ email: 1 }); // Fast email lookups for login/signup

module.exports = mongoose.model('User', userSchema);
