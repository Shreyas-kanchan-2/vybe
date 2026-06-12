// index.js — VYBE Main Server

// Prevent server crash from unhandled exceptions/rejections
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

require('dotenv').config();

// ─── BOOT-TIME ENVIRONMENT VALIDATION ─────────────────────────────
const REQUIRED_ENV_PROD = ['MONGO_URI', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'ADMIN_USER', 'ADMIN_PASS'];
if (process.env.NODE_ENV === 'production') {
  const missing = REQUIRED_ENV_PROD.filter(key => !process.env[key]);
  if (missing.length > 0) {
    console.error(`\ud83d\udea8 FATAL: Missing required environment variables in production: ${missing.join(', ')}`);
    process.exit(1);
  }
}

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');

const setupSockets = require('./socket');
const socialController = require('./controllers/socialController');
const mongoose = require('mongoose');
const Waitlist = require('./models/Waitlist');

let dbError = null;
// Connect to MongoDB with production-safe settings
mongoose.set('bufferCommands', false); // Fail fast instead of queuing queries when disconnected
mongoose.connect(process.env.MONGO_URI, {
  serverSelectionTimeoutMS: 5000,
  socketTimeoutMS: 30000,
})
  .then(() => {
    console.log('\ud83d\udce6 Connected to MongoDB');
    dbError = null;
  })
  .catch(err => {
    console.error('MongoDB connection error:', err);
    dbError = err.message || err.toString();
    if (process.env.NODE_ENV === 'production') {
      console.error('\ud83d\udea8 FATAL: Cannot connect to MongoDB in production. Exiting.');
      process.exit(1);
    }
  });

const app = express();
const server = http.createServer(app);

// ─── CORS ────────────────────────────────────────────────────────
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim())
  : ['https://vybeconnect.in', 'https://www.vybeconnect.in', 'https://vybe-6vjl.onrender.com'];

const corsOptions = {
  origin: (origin, callback) => {
    // Allow server-to-server or REST clients with no origin headers
    if (!origin) return callback(null, true);

    // Automatically allow localhost in non-production environments
    const isLocal = origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:') || origin === 'http://localhost' || origin === 'http://127.0.0.1';
    if (isLocal && process.env.NODE_ENV !== 'production') {
      return callback(null, true);
    }

    if (
      allowedOrigins.includes(origin) ||
      allowedOrigins.includes('*') ||
      origin.endsWith('.onrender.com')
    ) {
      return callback(null, true);
    }

    return callback(new Error(`Origin ${origin} not allowed by CORS`));
  },
  credentials: true
};

app.use(cors(corsOptions));
app.use(express.json());

// ─── SOCKET.IO ───────────────────────────────────────────────────
const io = new Server(server, {
  cors: {
    origin: corsOptions.origin,
    methods: ['GET', 'POST'],
    credentials: true
  },
  pingTimeout: 60000,
  pingInterval: 25000
});

setupSockets(io);

// Serve the public folder (your HTML/CSS/JS frontend) with optimized cache headers
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      // Never cache HTML layout files so users always see the latest layout
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
    } else {
      // Cache other static assets (JS, CSS, images) but require ETag validation (no-cache)
      // to ensure clients download updates immediately when they are deployed.
      res.setHeader('Cache-Control', 'public, no-cache');
    }
  }
}));

// ─── API ROUTES ──────────────────────────────────────────────────
const { router: authRouter, authenticateToken } = require('./routes/auth');
app.use('/api/auth', authRouter);

const profileRouter = require('./routes/profile');
app.use('/api/profile', profileRouter);

app.use('/uploads', express.static(path.join(__dirname, '..', 'uploads')));

// Test route (Useful if frontend is hosted separately or for Railway health checks)
app.get('/', (req, res) => {
  res.send('Vybe backend running');
});

// Health check
app.get('/api/health', (req, res) => {
  const readyState = mongoose.connection.readyState;
  const dbStatus = ['disconnected', 'connected', 'connecting', 'disconnecting'][readyState];
  const isHealthy = readyState === 1; // 1 = connected
  
  const statusCode = isHealthy ? 200 : 503;
  res.status(statusCode).json({ 
    status: isHealthy ? 'ok' : 'degraded', 
    database: dbStatus,
    uptime: process.uptime(), 
    timestamp: Date.now() 
  });
});

// Waitlist signup (stores email in MongoDB collection)
app.post('/api/waitlist', async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Invalid email' });
    }
    const normalizedEmail = email.toLowerCase().trim();

    // Check if duplicate
    const duplicate = await Waitlist.findOne({ email: normalizedEmail });
    if (duplicate) {
      const count = await Waitlist.countDocuments();
      return res.json({ message: 'Already on list', count });
    }

    const entry = new Waitlist({ email: normalizedEmail });
    await entry.save();

    const count = await Waitlist.countDocuments();
    console.log(`📧 New waitlist signup: ${normalizedEmail} (total: ${count})`);
    res.json({ message: 'Added to waitlist', count });
  } catch (err) {
    next(err);
  }
});

// Get waitlist count (public)
app.get('/api/waitlist/count', async (req, res, next) => {
  try {
    const count = await Waitlist.countDocuments();
    res.json({ count: count + 2847 }); // base count for social proof
  } catch (err) {
    next(err);
  }
});

// Dynamic ICE/TURN configuration endpoint
app.get('/api/webrtc/ice', async (req, res) => {
  const meteredApiKey = process.env.METERED_API_KEY;
  const meteredSubdomain = process.env.METERED_SUBDOMAIN;

  if (meteredApiKey && meteredSubdomain) {
    try {
      console.log('[WebRTC ICE] Querying Metered.ca TURN credentials...');
      const response = await fetch(`https://${meteredSubdomain}.metered.ca/api/v1/turn/credentials?apiKey=${meteredApiKey}`);
      if (response.ok) {
        const iceServers = await response.json();
        return res.json({ iceServers });
      } else {
        console.error('[WebRTC ICE] Metered API error:', response.statusText);
      }
    } catch (err) {
      console.error('[WebRTC ICE] Fetching Metered credentials failed:', err.message);
    }
  }

  // Fallback to Google STUN only
  res.json({
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ]
  });
});

// ─── VIEW ONCE MEDIA SYSTEM ──────────────────────────────────────
const multer = require('multer');
const fs = require('fs');
const { registerMedia, getMedia, viewMedia, atomicViewMedia, setRecipient, reportMedia, deleteMediaPermanently, getAllMediaRecords, UPLOAD_DIR } = require('./mediaStore');
const { banUser, reportsLog, isBanned } = require('./moderation');

// Multer Disk storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const ext = path.extname(file.originalname);
    cb(null, file.fieldname + '-' + uniqueSuffix + ext);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: 10 * 1024 * 1024 // 10MB file limit
  },
  fileFilter: (req, file, cb) => {
    const isAllowed = file.mimetype.startsWith('image/') || file.mimetype.startsWith('video/') || file.mimetype === 'application/octet-stream';
    if (isAllowed) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Only images and videos are allowed!'));
    }
  }
});

// Per-IP upload rate limiting
const uploadRateLimits = new Map();
const UPLOAD_RATE_WINDOW = 60 * 1000; // 1 minute
const UPLOAD_RATE_MAX = 10; // max 10 uploads per minute per IP

function checkUploadRateLimit(ip) {
  const now = Date.now();
  if (!uploadRateLimits.has(ip)) {
    uploadRateLimits.set(ip, []);
  }
  const timestamps = uploadRateLimits.get(ip).filter(t => now - t < UPLOAD_RATE_WINDOW);
  timestamps.push(now);
  uploadRateLimits.set(ip, timestamps);
  return timestamps.length <= UPLOAD_RATE_MAX;
}

// 1. Upload Media endpoint
app.post('/api/media/upload', upload.fields([
  { name: 'media', maxCount: 1 },
  { name: 'thumbnail', maxCount: 1 }
]), async (req, res, next) => {
  try {
    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    
    if (!checkUploadRateLimit(ip)) {
      return res.status(429).json({ error: 'Upload rate limit exceeded. Try again later.' });
    }
    
    if (!req.files || !req.files['media']) {
      return res.status(400).json({ error: 'No media file uploaded.' });
    }

    if (isBanned(ip)) {
      return res.status(403).json({ error: 'Banned users cannot upload media.' });
    }

    const file = req.files['media'][0];
    const thumbnailFile = req.files['thumbnail'] ? req.files['thumbnail'][0] : null;

    const viewOnce = req.body.viewOnce === 'true';
    const expirySeconds = viewOnce ? 3600 : 86400; // 1 hour for view-once, 24 hours for normal media
    const senderSocketId = req.body.senderSocketId || '';
    const roomId = req.body.roomId || '';

    const { analyzeImage } = require('./nsfwDetector');

    // Run NSFW skin tone analysis
    let nsfw = false;
    let nsfwScore = 0;

    // Optimize: Analyze the smaller client-generated thumbnail first if available (for both images and videos)
    // to prevent CPU blocking and memory OOM on large original files.
    if (thumbnailFile) {
      const result = await analyzeImage(thumbnailFile.path);
      nsfw = result.nsfw;
      nsfwScore = result.score;
    } else if (file.mimetype.startsWith('image/')) {
      const result = await analyzeImage(file.path);
      nsfw = result.nsfw;
      nsfwScore = result.score;
    }

    // Register media
    const media = await registerMedia({
      file,
      thumbnailFile,
      viewOnce,
      expirySeconds,
      senderSocketId,
      roomId,
      nsfw,
      nsfwScore
    });

    res.json({
      mediaId: media.id,
      viewOnce: media.viewOnce,
      expiresAt: media.expiresAt.getTime(),
      expiresIn: Math.round((media.expiresAt.getTime() - Date.now()) / 1000),
      nsfw: media.nsfw,
      thumbnailUrl: `/api/media/thumbnail/${media.id}`
    });
  } catch (err) {
    next(err);
  }
});

// 2. Serve Media Thumbnail endpoint
app.get('/api/media/thumbnail/:mediaId', async (req, res) => {
  const media = await getMedia(req.params.mediaId);
  if (!media || !media.thumbnailPath) {
    return res.status(404).send('Thumbnail not found');
  }

  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.sendFile(path.resolve(media.thumbnailPath));
});

// 3. View Media endpoint
// For viewOnce media: requester must pass ?sid=<socketId>.
// Returns:
//   200 — authorized, streams media (view consumed atomically)
//   403 — sender tried to view their own viewOnce media
//   403 — requester is not the intended recipient
//   410 — media already viewed
//   404 — not found / expired
app.get('/api/media/view/:mediaId', async (req, res) => {
  const mediaId = req.params.mediaId;
  const media = await getMedia(mediaId);

  if (!media) {
    return res.status(404).send('Media not found or expired.');
  }

  // ── viewOnce: enforce server-side authorization ──────────────────
  if (media.viewOnce) {
    // Already viewed (file deleted, record still in store for reference)
    if (media.viewed) {
      return res.status(410).json({ error: 'already_viewed' });
    }

    if (!media.filePath) {
      return res.status(404).send('Media not found or expired.');
    }

    const requesterSocketId = req.query.sid || '';

    // atomicViewMedia returns a string for denied states,
    // or { result:'ok', filePath, thumbnailPath, mimeType } for authorized.
    const authResult = await atomicViewMedia(mediaId, requesterSocketId);

    if (typeof authResult === 'string') {
      switch (authResult) {
        case 'sender':
          console.log(`[ViewOnce] Blocked sender ${requesterSocketId} from viewing own media ${mediaId}`);
          return res.status(403).json({ error: 'sender_blocked' });

        case 'not_recipient':
          console.log(`[ViewOnce] Blocked non-recipient ${requesterSocketId} from viewing media ${mediaId}`);
          return res.status(403).json({ error: 'not_recipient' });

        case 'already_viewed':
          console.log(`[ViewOnce] Media ${mediaId} already consumed, denying ${requesterSocketId}`);
          return res.status(410).json({ error: 'already_viewed' });

        case 'not_found':
          return res.status(404).send('Media not found or expired.');

        default:
          return res.status(500).send('Internal error.');
      }
    }

    // authResult is { result:'ok', filePath, thumbnailPath, mimeType }
    // Read buffer from the saved path (captured BEFORE deletion), then delete.
    const { filePath, thumbnailPath, mimeType } = authResult;

    try {
      const buffer = fs.readFileSync(path.resolve(filePath));

      res.setHeader('Content-Type', mimeType);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.send(buffer);

      // Delete physical files AFTER the buffer has been sent
      try {
        if (filePath && fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
          console.log(`[ViewOnce] Deleted media file: ${filePath}`);
        }
        if (thumbnailPath && fs.existsSync(thumbnailPath)) {
          fs.unlinkSync(thumbnailPath);
          console.log(`[ViewOnce] Deleted thumbnail: ${thumbnailPath}`);
        }
      } catch (delErr) {
        console.error(`[ViewOnce] Error deleting files for ${mediaId}:`, delErr);
      }
    } catch (err) {
      console.error(`[Server Error] Error reading viewOnce media ${mediaId}:`, err);
      res.status(500).send('Internal Server Error');
    }
    return;
  }

  // ── Normal (non-viewOnce) media — no auth required ───────────────
  if (!media.filePath) {
    return res.status(404).send('Media not found, viewed, or expired.');
  }

  try {
    const buffer = fs.readFileSync(path.resolve(media.filePath));

    res.setHeader('Content-Type', media.mimeType);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.send(buffer);

    // Mark as viewed (non-destructive for normal media)
    await viewMedia(mediaId);
  } catch (err) {
    console.error(`[Server Error] Error reading media ${mediaId}:`, err);
    res.status(500).send('Internal Server Error');
  }
});


// 4. Report Media endpoint
app.post('/api/media/report', async (req, res) => {
  const { mediaId, reason } = req.body;
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;

  if (!mediaId) {
    return res.status(400).json({ error: 'Media ID is required' });
  }

  const success = await reportMedia(mediaId, ip, reason || 'Reported by user');
  if (success) {
    // Escalate reporting on the sender user
    const media = (await getMedia(mediaId)) || (await getAllMediaRecords()).find(m => m.id === mediaId);
    if (media && media.senderSocketId) {
      const socket = io.sockets.sockets.get(media.senderSocketId);
      if (socket) {
        const senderIp = socket.handshake.headers['x-forwarded-for'] || socket.handshake.address;
        const { reportUser } = require('./moderation');
        reportUser(ip, senderIp, `Reported media: ${reason || 'Inappropriate media content'}`);
      }
    }
    return res.json({ success: true, message: 'Media reported successfully' });
  } else {
    return res.status(404).json({ error: 'Media not found or already deleted' });
  }
});

// ─── ADMIN MODERATION SYSTEM ─────────────────────────────────────
let ADMIN_USER = process.env.ADMIN_USER;
let ADMIN_PASS = process.env.ADMIN_PASS;

if (!ADMIN_USER || !ADMIN_PASS) {
  if (process.env.NODE_ENV === 'production') {
    console.error('\ud83d\udea8 FATAL: ADMIN_USER and ADMIN_PASS must be configured in production. Server refusing to start with default credentials.');
    process.exit(1);
  } else {
    console.warn('\u26a0\ufe0f WARNING: ADMIN_USER and ADMIN_PASS are missing. Falling back to development defaults.');
    ADMIN_USER = 'admin';
    ADMIN_PASS = 'vybe2026';
  }
}

const ADMIN_TOKEN = Buffer.from(`${ADMIN_USER}:${ADMIN_PASS}`).toString('base64');

function checkAdminAuth(req, res, next) {
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader === `Bearer ${ADMIN_TOKEN}`) {
    next();
  } else {
    res.status(401).json({ error: 'Unauthorized. Admin credentials invalid.' });
  }
}

// Admin login route
app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  if (username === ADMIN_USER && password === ADMIN_PASS) {
    res.json({ success: true, token: ADMIN_TOKEN });
  } else {
    res.status(401).json({ error: 'Invalid credentials.' });
  }
});

// Admin stats
app.get('/api/admin/stats', checkAdminAuth, async (req, res) => {
  const { getStats } = require('./matchmaking');
  const { userStats } = require('./moderation');
  const mediaRecords = await getAllMediaRecords();
  res.json({
    matchmakerStats: getStats(),
    reports: reportsLog,
    userStats,
    mediaRecords: mediaRecords.map(m => ({
      id: m.id,
      originalName: m.originalName,
      mimeType: m.mimeType,
      viewOnce: m.viewOnce,
      expiresAt: m.expiresAt,
      nsfw: m.nsfw,
      nsfwScore: m.nsfwScore,
      status: m.status,
      reported: m.reported,
      reports: m.reports,
      createdAt: m.createdAt
    }))
  });
});

// Admin action: Ban user
app.post('/api/admin/ban', checkAdminAuth, (req, res) => {
  const { ip, reason } = req.body;
  if (!ip) return res.status(400).json({ error: 'IP is required' });
  banUser(ip, reason || 'Banned by admin');
  res.json({ success: true, message: `Banned IP ${ip} successfully.` });
});

// Admin action: Delete media permanently
app.post('/api/admin/delete-media', checkAdminAuth, async (req, res) => {
  const { mediaId } = req.body;
  if (!mediaId) return res.status(400).json({ error: 'Media ID is required' });
  const success = await deleteMediaPermanently(mediaId);
  if (success) {
    res.json({ success: true, message: 'Deleted media permanently.' });
  } else {
    res.status(404).json({ error: 'Media not found.' });
  }
});

// ─── ADMIN WEB DASHBOARD ROUTE ───────────────────────────────────
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'admin.html'));
});

// ─── SOCIAL REST API ─────────────────────────────────────────────

// Get user profile (authenticated)
app.get('/api/social/user/:userId', authenticateToken, async (req, res) => {
  try {
    const user = await socialController.getUserProfile(req.params.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update user profile (authenticated + ownership check)
app.put('/api/social/user/:userId', authenticateToken, async (req, res) => {
  try {
    if (req.user.userId !== req.params.userId) {
      return res.status(403).json({ error: 'forbidden', message: 'Cannot modify another user\'s profile.' });
    }
    const updated = await socialController.updateUserProfile(req.params.userId, req.body);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Get VHOMIES list (authenticated + ownership check)
app.get('/api/social/user/:userId/vhomies', authenticateToken, async (req, res) => {
  try {
    if (req.user.userId !== req.params.userId) {
      return res.status(403).json({ error: 'forbidden', message: 'Cannot access another user\'s data.' });
    }
    const vhomies = await socialController.getVhomies(req.params.userId);
    res.json({ vhomies });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get pending friend requests (authenticated + ownership check)
app.get('/api/social/user/:userId/requests', authenticateToken, async (req, res) => {
  try {
    if (req.user.userId !== req.params.userId) {
      return res.status(403).json({ error: 'forbidden', message: 'Cannot access another user\'s data.' });
    }
    const requests = await socialController.getPendingRequests(req.params.userId);
    res.json({ requests });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get notifications (authenticated + ownership check)
app.get('/api/social/user/:userId/notifications', authenticateToken, async (req, res) => {
  try {
    if (req.user.userId !== req.params.userId) {
      return res.status(403).json({ error: 'forbidden', message: 'Cannot access another user\'s data.' });
    }
    const notifications = await socialController.getNotifications(req.params.userId);
    const unreadCount = await socialController.getUnreadNotificationCount(req.params.userId);
    res.json({ notifications, unreadCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get VHOMIE chat history (authenticated + participant check)
app.get('/api/social/chat/:chatId/messages', authenticateToken, async (req, res) => {
  const users = req.params.chatId.split('_');
  if (users.length !== 2) return res.status(400).json({ error: 'Invalid chat ID' });
  if (!users.includes(req.user.userId)) {
    return res.status(403).json({ error: 'forbidden', message: 'Cannot access this chat.' });
  }
  try {
    const messages = await socialController.getChatHistory(users[0], users[1]);
    res.json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Global Error Handler Middleware
app.use((err, req, res, next) => {
  console.error('[Server Error]', err.stack || err);
  res.status(500).json({ error: 'Internal Server Error' });
});

// ─── CATCH-ALL — Serve index.html for all routes ─────────────────
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// ─── START SERVER ────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, "0.0.0.0", () => {
  console.log(`
  ██╗   ██╗██╗   ██╗██████╗ ███████╗
  ██║   ██║╚██╗ ██╔╝██╔══██╗██╔════╝
  ██║   ██║ ╚████╔╝ ██████╔╝█████╗  
  ╚██╗ ██╔╝  ╚██╔╝  ██╔══██╗██╔══╝  
   ╚████╔╝    ██║   ██████╔╝███████╗
    ╚═══╝     ╚═╝   ╚═════╝ ╚══════╝
                                     
  🚀 Server running on http://localhost:${PORT}
  📡 Socket.IO ready
  🌍 Serving frontend from /public
  `);
});
