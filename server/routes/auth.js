const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const mongoose = require('mongoose');
const User = require('../models/User');
const { sendVerificationEmail } = require('../mailer');

let JWT_ACCESS_SECRET = process.env.JWT_ACCESS_SECRET;
let JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET;

if (!JWT_ACCESS_SECRET || !JWT_REFRESH_SECRET) {
  if (process.env.NODE_ENV === 'production') {
    console.warn('⚠️ WARNING: JWT_ACCESS_SECRET or JWT_REFRESH_SECRET is not configured. Generating secure random keys for this session to prevent token spoofing.');
    JWT_ACCESS_SECRET = JWT_ACCESS_SECRET || crypto.randomBytes(32).toString('hex');
    JWT_REFRESH_SECRET = JWT_REFRESH_SECRET || crypto.randomBytes(32).toString('hex');
  } else {
    console.warn('⚠️ WARNING: JWT secrets are missing. Falling back to development defaults.');
    JWT_ACCESS_SECRET = JWT_ACCESS_SECRET || 'vybe_secret_access_key_2026';
    JWT_REFRESH_SECRET = JWT_REFRESH_SECRET || 'vybe_secret_refresh_key_2026';
  }
}

// Rate limiter middleware (in-memory)
const rateLimitWindow = 15 * 60 * 1000; // 15 mins
const maxRequests = 100; // max 100 requests per IP
const ipRequests = new Map();

function rateLimiter(req, res, next) {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  const now = Date.now();

  if (!ipRequests.has(ip)) {
    ipRequests.set(ip, []);
  }

  const timestamps = ipRequests.get(ip).filter(t => now - t < rateLimitWindow);
  timestamps.push(now);
  ipRequests.set(ip, timestamps);

  if (timestamps.length > maxRequests) {
    return res.status(429).json({ 
      error: 'too_many_requests', 
      message: 'Too many requests from this IP. Please try again later.' 
    });
  }

  next();
}

// CSRF check middleware
function csrfCheck(req, res, next) {
  const origin = req.headers['origin'];
  const host = req.headers['host'];

  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }

  if (origin && !origin.includes(host)) {
    return res.status(403).json({ error: 'csrf_detected', message: 'CSRF validation failed.' });
  }

  next();
}

// Apply middlewares to auth router
router.use(rateLimiter);
router.use(csrfCheck);

// Helper: Password validation
function validatePassword(password) {
  if (!password || password.length < 8) return false;
  const hasUpper = /[A-Z]/.test(password);
  const hasLower = /[a-z]/.test(password);
  const hasDigit = /[0-9]/.test(password);
  const hasSpecial = /[!@#$%^&*(),.?":{}|<>]/.test(password);
  return hasUpper && hasLower && hasDigit && hasSpecial;
}

// Helper: Email validation
function validateEmail(email) {
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return re.test(String(email).toLowerCase());
}

// Helper: Generate tokens
function generateAccessToken(user) {
  return jwt.sign(
    { userId: user.userId, name: user.name, email: user.email },
    JWT_ACCESS_SECRET,
    { expiresIn: '15m' }
  );
}

function generateRefreshToken(user, rememberMe) {
  const expiresIn = rememberMe ? '30d' : '7d';
  return jwt.sign(
    { userId: user.userId },
    JWT_REFRESH_SECRET,
    { expiresIn }
  );
}

// Middleware: Authenticate access token
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  
  if (!token) return res.status(401).json({ error: 'unauthorized', message: 'Access token required' });
  
  jwt.verify(token, JWT_ACCESS_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ error: 'forbidden', message: 'Access token expired or invalid' });
    }
    req.user = user;
    next();
  });
}

// 1. POST /signup
router.post('/signup', async (req, res) => {
  try {
    const { name, email, password } = req.body;
    
    // Field validation
    if (!name || name.trim().length < 3 || name.trim().length > 30) {
      return res.status(400).json({ error: 'invalid_name', message: 'Name must be between 3 and 30 characters.' });
    }
    
    if (!email || !validateEmail(email)) {
      return res.status(400).json({ error: 'invalid_email', message: 'Please provide a valid email address.' });
    }
    
    if (!validatePassword(password)) {
      return res.status(400).json({ 
        error: 'invalid_password', 
        message: 'Password must be at least 8 characters, and contain at least one uppercase, lowercase, number, and special character.' 
      });
    }

    const normalizedEmail = email.toLowerCase().trim();

    // Check duplicate
    const duplicate = await User.findOne({ email: normalizedEmail });
    if (duplicate) {
      return res.status(400).json({ error: 'duplicate_email', message: 'Email address is already in use.' });
    }

    // Generate MongoDB ObjectId & map to userId
    const newId = new mongoose.Types.ObjectId();
    const userId = newId.toString();

    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);
    const verificationToken = crypto.randomBytes(32).toString('hex');
    
    // Create User (default username to name, space characters removed)
    const username = name.trim().replace(/\s+/g, '_');
    
    const user = new User({
      _id: newId,
      userId,
      name: name.trim(),
      username,
      email: normalizedEmail,
      passwordHash,
      verificationToken,
      emailVerified: false
    });

    await user.save();

    // Generate verification link using APP_URL
    const port = process.env.PORT || 3000;
    const baseUrl = process.env.APP_URL || `http://localhost:${port}`;
    const verificationUrl = `${baseUrl}/api/auth/verify?token=${verificationToken}`;

    // Send verification email via Resend
    try {
      await sendVerificationEmail(normalizedEmail, name.trim(), verificationUrl);
    } catch (mailErr) {
      console.error(`[Resend Mail Error] Failed to send verification email to ${normalizedEmail}:`, mailErr.message);
    }

    res.status(201).json({ 
      success: true, 
      message: 'Account created! Please check your verification link in logs.',
      email: normalizedEmail,
      verificationToken
    });
  } catch (err) {
    console.error('Signup error:', err);
    res.status(500).json({ error: 'server_error', message: 'Internal server error during registration.' });
  }
});

// 2. GET /verify (User clicks link in browser)
router.get('/verify', async (req, res) => {
  try {
    const { token } = req.query;
    if (!token) {
      return res.status(400).send('<h1>Error: Verification token is required.</h1>');
    }

    const user = await User.findOne({ verificationToken: token });
    if (!user) {
      return res.status(400).send(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>VYBE — Verification Failed</title>
          <link href="https://fonts.googleapis.com/css2?family=Syne:wght@800&family=DM+Sans:wght@400;700&display=swap" rel="stylesheet">
          <style>
            body { background: #080808; color: #F5F5F0; font-family: 'DM Sans', sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; text-align: center; }
            .card { background: #111; border: 1px solid #222; padding: 40px; border-radius: 24px; max-width: 400px; box-shadow: 0 16px 48px rgba(0,0,0,0.8); }
            h1 { font-family: 'Syne', sans-serif; color: #FF4D6D; margin-bottom: 16px; }
            p { color: #888880; line-height: 1.5; margin-bottom: 24px; }
            a { background: #FF4D6D; color: #000; padding: 12px 24px; border-radius: 100px; text-decoration: none; font-weight: 700; display: inline-block; }
          </style>
        </head>
        <body>
          <div class="card">
            <h1>Verification Failed</h1>
            <p>The verification token is invalid or has expired.</p>
            <a href="/">Go to Home</a>
          </div>
        </body>
        </html>
      `);
    }

    user.emailVerified = true;
    user.verificationToken = null;
    await user.save();

    res.send(`
      <!DOCTYPE html>
      <html>
      <head>
        <title>VYBE — Email Verified</title>
        <link href="https://fonts.googleapis.com/css2?family=Syne:wght@800&family=DM+Sans:wght@400;700&display=swap" rel="stylesheet">
        <style>
          body { background: #080808; color: #F5F5F0; font-family: 'DM Sans', sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; text-align: center; }
          .card { background: #111; border: 1px solid #222; padding: 40px; border-radius: 24px; max-width: 400px; box-shadow: 0 16px 48px rgba(0,0,0,0.8); }
          h1 { font-family: 'Syne', sans-serif; color: #CAFF00; margin-bottom: 16px; }
          p { color: #888880; line-height: 1.5; margin-bottom: 24px; }
          a { background: #CAFF00; color: #000; padding: 12px 28px; border-radius: 100px; text-decoration: none; font-weight: 700; display: inline-block; transition: transform 0.2s; }
          a:hover { transform: scale(1.05); }
        </style>
      </head>
      <body>
        <div class="card">
          <h1>Email Verified!</h1>
          <p>Your VYBE account has been successfully verified. You can now log in and connect with VHOMIES.</p>
          <a href="/">Go to Login</a>
        </div>
      </body>
      </html>
    `);
  } catch (err) {
    console.error('Verify token error:', err);
    res.status(500).send('<h1>Internal Server Error</h1>');
  }
});

// 3. POST /resend-verification
router.post('/resend-verification', async (req, res) => {
  try {
    const { email } = req.body;
    if (!email) {
      return res.status(400).json({ error: 'email_required', message: 'Email address is required.' });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });
    if (!user) {
      // Don't disclose if email exists for privacy
      return res.json({ success: true, message: 'If the email exists and is not verified, a new link has been generated.' });
    }

    if (user.emailVerified) {
      return res.status(400).json({ error: 'already_verified', message: 'This email is already verified.' });
    }

    const verificationToken = crypto.randomBytes(32).toString('hex');
    user.verificationToken = verificationToken;
    await user.save();

    const port = process.env.PORT || 3000;
    const baseUrl = process.env.APP_URL || `http://localhost:${port}`;
    const verificationUrl = `${baseUrl}/api/auth/verify?token=${verificationToken}`;

    // Send verification email via Resend
    try {
      await sendVerificationEmail(user.email, user.name || user.username, verificationUrl);
    } catch (mailErr) {
      console.error(`[Resend Mail Error] Failed to resend verification email to ${user.email}:`, mailErr.message);
    }

    res.json({ success: true, message: 'Verification link resent successfully.' });
  } catch (err) {
    console.error('Resend verification error:', err);
    res.status(500).json({ error: 'server_error', message: 'Internal server error.' });
  }
});

// 4. POST /login
router.post('/login', async (req, res) => {
  try {
    const { email, password, rememberMe } = req.body;

    if (!email || !password) {
      return res.status(400).json({ error: 'fields_required', message: 'Email and password are required.' });
    }

    const user = await User.findOne({ email: email.toLowerCase().trim() });
    if (!user || !user.passwordHash) {
      return res.status(401).json({ error: 'invalid_credentials', message: 'Invalid email or password.' });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(401).json({ error: 'invalid_credentials', message: 'Invalid email or password.' });
    }

    if (!user.emailVerified) {
      return res.status(403).json({ 
        error: 'email_not_verified', 
        message: 'Please verify your email address before logging in.',
        email: user.email
      });
    }

    user.lastLogin = Date.now();
    await user.save();

    const accessToken = generateAccessToken(user);
    const refreshToken = generateRefreshToken(user, rememberMe);

    res.json({
      success: true,
      accessToken,
      refreshToken,
      user: {
        userId: user.userId,
        name: user.name,
        username: user.username,
        email: user.email,
        avatar: user.avatar,
        joinDate: user.createdAt
      }
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'server_error', message: 'Internal server error during login.' });
  }
});

// 5. POST /refresh
router.post('/refresh', async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) {
      return res.status(400).json({ error: 'token_required', message: 'Refresh token is required.' });
    }

    jwt.verify(refreshToken, JWT_REFRESH_SECRET, async (err, decoded) => {
      if (err) {
        return res.status(401).json({ error: 'invalid_token', message: 'Refresh token expired or invalid.' });
      }

      const user = await User.findOne({ userId: decoded.userId });
      if (!user) {
        return res.status(401).json({ error: 'invalid_token', message: 'User not found.' });
      }

      const accessToken = generateAccessToken(user);
      res.json({ success: true, accessToken });
    });
  } catch (err) {
    console.error('Token refresh error:', err);
    res.status(500).json({ error: 'server_error', message: 'Internal server error.' });
  }
});

// 6. GET /me (Retrieve authenticated user profile)
router.get('/me', authenticateToken, async (req, res) => {
  try {
    const user = await User.findOne({ userId: req.user.userId });
    if (!user) {
      return res.status(404).json({ error: 'user_not_found', message: 'User profile not found.' });
    }

    res.json({
      success: true,
      user: {
        userId: user.userId,
        name: user.name,
        username: user.username,
        email: user.email,
        avatar: user.avatar,
        joinDate: user.createdAt
      }
    });
  } catch (err) {
    console.error('Auth /me error:', err);
    res.status(500).json({ error: 'server_error', message: 'Internal server error.' });
  }
});

module.exports = {
  router,
  authenticateToken,
  getJwtAccessSecret: () => JWT_ACCESS_SECRET
};
