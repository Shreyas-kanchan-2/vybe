// index.js — VYBE Main Server

// Prevent server crash from unhandled exceptions/rejections
process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');

const setupSockets = require('./socket');
const socialController = require('./controllers/socialController');
const mongoose = require('mongoose');

// Connect to MongoDB
mongoose.connect(process.env.MONGO_URI)
  .then(() => console.log('📦 Connected to MongoDB'))
  .catch(err => console.error('MongoDB connection error:', err));

const app = express();
const server = http.createServer(app);

// ─── CORS ────────────────────────────────────────────────────────
app.use(cors({ origin: '*' }));
app.use(express.json());

// ─── SOCKET.IO ───────────────────────────────────────────────────
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ['GET', 'POST']
  },
  pingTimeout: 60000,
  pingInterval: 25000
});

setupSockets(io);

// Serve the public folder (your HTML/CSS/JS frontend) with cache-busting headers
app.use(express.static(path.join(__dirname, '..', 'public'), {
  setHeaders: (res, filePath) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}));

// ─── API ROUTES ──────────────────────────────────────────────────
const { router: authRouter } = require('./routes/auth');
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
  res.json({ status: 'ok', uptime: process.uptime(), timestamp: Date.now() });
});

// Waitlist signup (stores email in memory — replace with DB later)
const waitlist = [];
app.post('/api/waitlist', (req, res) => {
  const { email } = req.body;
  if (!email || !email.includes('@')) {
    return res.status(400).json({ error: 'Invalid email' });
  }
  if (waitlist.find(e => e.email === email)) {
    return res.json({ message: 'Already on list', count: waitlist.length });
  }
  waitlist.push({ email, joinedAt: new Date().toISOString() });
  console.log(`📧 New waitlist signup: ${email} (total: ${waitlist.length})`);
  res.json({ message: 'Added to waitlist', count: waitlist.length });
});

// Get waitlist count (public)
app.get('/api/waitlist/count', (req, res) => {
  res.json({ count: waitlist.length + 2847 }); // base count for social proof
});

// ─── VIEW ONCE MEDIA SYSTEM ──────────────────────────────────────
const multer = require('multer');
const fs = require('fs');
const { registerMedia, getMedia, viewMedia, atomicViewMedia, setRecipient, reportMedia, deleteMediaPermanently, getAllMediaRecords, UPLOAD_DIR } = require('./mediaStore');
const { analyzeImage } = require('./nsfwDetector');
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

// 1. Upload Media endpoint
app.post('/api/media/upload', upload.fields([
  { name: 'media', maxCount: 1 },
  { name: 'thumbnail', maxCount: 1 }
]), async (req, res, next) => {
  try {
    if (!req.files || !req.files['media']) {
      return res.status(400).json({ error: 'No media file uploaded.' });
    }

    const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    if (isBanned(ip)) {
      return res.status(403).json({ error: 'Banned users cannot upload media.' });
    }

    const file = req.files['media'][0];
    const thumbnailFile = req.files['thumbnail'] ? req.files['thumbnail'][0] : null;

    const viewOnce = req.body.viewOnce === 'true';
    const expirySeconds = viewOnce ? 3600 : 86400; // 1 hour for view-once, 24 hours for normal media
    const senderSocketId = req.body.senderSocketId || '';
    const roomId = req.body.roomId || '';

    // Run NSFW skin tone analysis
    let nsfw = false;
    let nsfwScore = 0;

    // Analyze main file if image, otherwise analyze thumbnail
    if (file.mimetype.startsWith('image/')) {
      const result = await analyzeImage(file.path);
      nsfw = result.nsfw;
      nsfwScore = result.score;
    } else if (thumbnailFile) {
      const result = await analyzeImage(thumbnailFile.path);
      nsfw = result.nsfw;
      nsfwScore = result.score;
    }

    // Register media
    const media = registerMedia({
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
      expiresAt: media.expiresAt,
      expiresIn: Math.round((media.expiresAt - Date.now()) / 1000),
      nsfw: media.nsfw,
      thumbnailUrl: `/api/media/thumbnail/${media.id}`
    });
  } catch (err) {
    next(err);
  }
});

// 2. Serve Media Thumbnail endpoint
app.get('/api/media/thumbnail/:mediaId', (req, res) => {
  const media = getMedia(req.params.mediaId);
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
app.get('/api/media/view/:mediaId', (req, res) => {
  const mediaId = req.params.mediaId;
  const media = getMedia(mediaId);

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
    const authResult = atomicViewMedia(mediaId, requesterSocketId);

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
    viewMedia(mediaId);
  } catch (err) {
    console.error(`[Server Error] Error reading media ${mediaId}:`, err);
    res.status(500).send('Internal Server Error');
  }
});


// 4. Report Media endpoint
app.post('/api/media/report', (req, res) => {
  const { mediaId, reason } = req.body;
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;

  if (!mediaId) {
    return res.status(400).json({ error: 'Media ID is required' });
  }

  const success = reportMedia(mediaId, ip, reason || 'Reported by user');
  if (success) {
    // Escalate reporting on the sender user
    const media = getMedia(mediaId) || getAllMediaRecords().find(m => m.id === mediaId);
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
const ADMIN_USER = process.env.ADMIN_USER || 'admin';
const ADMIN_PASS = process.env.ADMIN_PASS || 'vybe2026';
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
app.get('/api/admin/stats', checkAdminAuth, (req, res) => {
  const { getStats } = require('./matchmaking');
  const { userStats } = require('./moderation');
  res.json({
    matchmakerStats: getStats(),
    reports: reportsLog,
    userStats,
    mediaRecords: getAllMediaRecords().map(m => ({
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
app.post('/api/admin/delete-media', checkAdminAuth, (req, res) => {
  const { mediaId } = req.body;
  if (!mediaId) return res.status(400).json({ error: 'Media ID is required' });
  const success = deleteMediaPermanently(mediaId);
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

// Get user profile
app.get('/api/social/user/:userId', async (req, res) => {
  try {
    const user = await socialController.getUserProfile(req.params.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Update user profile
app.put('/api/social/user/:userId', async (req, res) => {
  try {
    const updated = await socialController.updateUserProfile(req.params.userId, req.body);
    res.json(updated);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Get VHOMIES list
app.get('/api/social/user/:userId/vhomies', async (req, res) => {
  try {
    const vhomies = await socialController.getVhomies(req.params.userId);
    res.json({ vhomies });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get pending friend requests (inbox)
app.get('/api/social/user/:userId/requests', async (req, res) => {
  try {
    const requests = await socialController.getPendingRequests(req.params.userId);
    res.json({ requests });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get notifications
app.get('/api/social/user/:userId/notifications', async (req, res) => {
  try {
    const notifications = await socialController.getNotifications(req.params.userId);
    const unreadCount = await socialController.getUnreadNotificationCount(req.params.userId);
    res.json({ notifications, unreadCount });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get VHOMIE chat history
app.get('/api/social/chat/:chatId/messages', async (req, res) => {
  // Extract userIds from chatId e.g. "user1_user2"
  const users = req.params.chatId.split('_');
  if (users.length !== 2) return res.status(400).json({ error: 'Invalid chat ID' });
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
