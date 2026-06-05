const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const User = require('../models/User');
const { authenticateToken } = require('./auth');

const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

// Multer Config for Profile Avatars
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, 'avatar-' + uniqueSuffix + ext);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB limit
  fileFilter: (req, file, cb) => {
    const isAllowed = file.mimetype.startsWith('image/jpeg') || file.mimetype.startsWith('image/png') || file.mimetype.startsWith('image/webp');
    if (isAllowed) {
      cb(null, true);
    } else {
      cb(new Error('Invalid image type. Only JPG, PNG, and WEBP are supported!'));
    }
  }
});

// Helper: Reserved and offensive usernames
const RESERVED_USERNAMES = ['admin', 'system', 'vybe', 'moderator', 'support', 'staff', 'owner', 'guest', 'anonymous', 'chat', 'vhomie', 'social', 'api', 'auth', 'media', 'uploads'];

function isOffensiveOrReserved(username) {
  const normalized = username.toLowerCase().trim();
  if (RESERVED_USERNAMES.includes(normalized)) return true;
  
  const offensiveTerms = ['fuck', 'shit', 'asshole', 'bitch', 'cunt', 'nigger', 'faggot', 'bastard', 'dick', 'pussy'];
  return offensiveTerms.some(term => normalized.includes(term));
}

// Helper: Get remaining cooldown time
function getCooldownTime(history, maxLimit, daysWindow) {
  const now = Date.now();
  const windowMs = daysWindow * 24 * 60 * 60 * 1000;
  const activeChanges = history.filter(date => now - date.getTime() < windowMs);
  
  if (activeChanges.length < maxLimit) return null;
  
  const oldestChange = activeChanges.sort((a, b) => a.getTime() - b.getTime())[0];
  const nextAvailableTime = oldestChange.getTime() + windowMs;
  const remainingMs = nextAvailableTime - now;
  
  const days = Math.floor(remainingMs / (24 * 60 * 60 * 1000));
  const hours = Math.floor((remainingMs % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
  
  return {
    remainingMs,
    formatted: `${days} days ${hours} hours`
  };
}

// 1. GET /check-username (Live check, case-insensitive)
router.get('/check-username', async (req, res) => {
  try {
    const username = req.query.username;
    if (!username || username.trim().length < 3) {
      return res.status(400).json({ error: 'invalid_username', message: 'Username must be at least 3 characters.' });
    }

    const normalized = username.trim();

    if (isOffensiveOrReserved(normalized)) {
      return res.json({ available: false, message: '✗ Username not allowed' });
    }

    // Case-insensitive query
    const existing = await User.findOne({ 
      username: { $regex: new RegExp("^" + normalized + "$", "i") } 
    });

    // If check includes exclusion (e.g. self check)
    const excludeUserId = req.query.excludeUserId;
    if (existing && existing.userId === excludeUserId) {
      return res.json({ available: true, message: '✓ Current username' });
    }

    if (existing) {
      return res.json({ available: false, message: '✗ Username already taken' });
    }

    res.json({ available: true, message: '✓ Username available' });
  } catch (err) {
    console.error('Check username error:', err);
    res.status(500).json({ error: 'server_error', message: 'Internal server error.' });
  }
});

// 2. POST /upload-avatar (Max 3 changes in 7 days)
router.post('/upload-avatar', authenticateToken, upload.single('avatar'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'file_required', message: 'Please upload an image file.' });
    }

    const user = await User.findOne({ userId: req.user.userId });
    if (!user) {
      return res.status(404).json({ error: 'user_not_found', message: 'User not found.' });
    }

    // Cooldown check: max 3 changes in 7 days
    const cooldown = getCooldownTime(user.profilePictureChangeHistory, 3, 7);
    if (cooldown) {
      // Clean up the uploaded file to prevent disk fill-up
      fs.unlinkSync(req.file.path);
      return res.status(400).json({
        error: 'limit_exceeded',
        title: 'MAX Profile Change Limit Reached',
        message: 'Profile picture can only be changed 3 times within a 7-day period.',
        cooldown: cooldown.formatted
      });
    }

    // Image processing: Crop to square, compress, and resize to 250x250
    try {
      const { Jimp } = require('jimp');
      const image = await Jimp.read(req.file.path);
      const w = image.width;
      const h = image.height;
      const size = Math.min(w, h);
      const x = Math.floor((w - size) / 2);
      const y = Math.floor((h - size) / 2);
      
      image.crop({ x, y, w: size, h: size });
      image.resize({ w: 250, h: 250 });
      
      await image.write(req.file.path);
    } catch (jimpErr) {
      console.error('Image processing failed:', jimpErr);
      try { fs.unlinkSync(req.file.path); } catch (e) {}
      return res.status(400).json({ error: 'invalid_image', message: 'Failed to process and crop the uploaded image.' });
    }

    // Save profile picture path (exposed via static /uploads mount)
    const relativePath = `/uploads/${req.file.filename}`;
    user.profilePicture = relativePath;
    user.profilePictureChangeHistory.push(new Date());
    await user.save();

    res.json({ success: true, profilePicture: relativePath });
  } catch (err) {
    console.error('Upload avatar error:', err);
    res.status(500).json({ error: 'server_error', message: err.message || 'Internal server error during upload.' });
  }
});

// 3. POST /update (Completes Profile Setup)
router.post('/update', authenticateToken, async (req, res) => {
  try {
    const { name, username, bio, gender, aiMatchEnabled } = req.body;
    
    // Server-side validation
    if (!name || name.trim().length < 3 || name.trim().length > 30) {
      return res.status(400).json({ error: 'invalid_name', message: 'Name must be between 3 and 30 characters.' });
    }

    if (!username || username.trim().length < 3) {
      return res.status(400).json({ error: 'invalid_username', message: 'Username must be at least 3 characters.' });
    }

    const user = await User.findOne({ userId: req.user.userId });
    if (!user) {
      return res.status(404).json({ error: 'user_not_found', message: 'User not found.' });
    }

    const newUsername = username.trim();

    // Check username changes & limits if username is modified
    const isUsernameChanged = user.username.toLowerCase() !== newUsername.toLowerCase();
    if (isUsernameChanged) {
      if (isOffensiveOrReserved(newUsername)) {
        return res.status(400).json({ error: 'username_not_allowed', message: 'Username is offensive or reserved.' });
      }

      // Check unique
      const duplicate = await User.findOne({ 
        username: { $regex: new RegExp("^" + newUsername + "$", "i") },
        userId: { $ne: user.userId }
      });
      if (duplicate) {
        return res.status(400).json({ error: 'duplicate_username', message: 'Username is already taken.' });
      }

      // Check cooldown (max 1 change in 7 days)
      if (user.usernameLastChanged) {
        const now = Date.now();
        const nextAvailable = user.usernameLastChanged.getTime() + (7 * 24 * 60 * 60 * 1000);
        if (now < nextAvailable) {
          const remainingMs = nextAvailable - now;
          const days = Math.floor(remainingMs / (24 * 60 * 60 * 1000));
          const hours = Math.floor((remainingMs % (24 * 60 * 60 * 1000)) / (60 * 60 * 1000));
          return res.status(400).json({
            error: 'limit_exceeded',
            title: 'MAX Username Change Limit Reached',
            message: 'Usernames can only be changed once every 7 days.',
            cooldown: `Available in: ${days} days ${hours} hours`
          });
        }
      }

      user.username = newUsername;
      user.usernameLastChanged = new Date();
    }

    // Update optional details
    user.name = name.trim();
    if (bio !== undefined) user.bio = bio.trim().substring(0, 150);
    if (gender !== undefined) user.gender = gender;
    if (aiMatchEnabled !== undefined) user.aiMatchEnabled = aiMatchEnabled;

    // Calculate Profile Completion Score (20% each)
    let score = 0;
    if (user.profilePicture) score += 20;
    if (user.username) score += 20;
    if (user.bio && user.bio.trim().length > 0) score += 20;
    if (user.gender && user.gender.trim().length > 0) score += 20;
    if (user.emailVerified) score += 20;

    user.profileCompletion = score;
    user.profileSetupCompleted = true;
    
    await user.save();

    res.json({
      success: true,
      message: 'Profile updated successfully!',
      user: {
        userId: user.userId,
        name: user.name,
        username: user.username,
        email: user.email,
        bio: user.bio,
        gender: user.gender,
        avatar: user.profilePicture || user.avatar,
        profileCompletion: user.profileCompletion,
        aiMatchEnabled: user.aiMatchEnabled,
        profileSetupCompleted: user.profileSetupCompleted
      }
    });
  } catch (err) {
    console.error('Update profile error:', err);
    res.status(500).json({ error: 'server_error', message: 'Internal server error.' });
  }
});

module.exports = router;
