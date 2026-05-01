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

// ─── STATIC FILES ────────────────────────────────────────────────
// Serve the public folder (your HTML/CSS/JS frontend)
app.use(express.static(path.join(__dirname, '..', 'public')));

// ─── API ROUTES ──────────────────────────────────────────────────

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
