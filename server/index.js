// index.js — VYBE Main Server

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
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',')
  : ['http://localhost:3000', 'http://localhost:5500', 'http://127.0.0.1:5500'];

app.use(cors({ origin: allowedOrigins, credentials: true }));
app.use(express.json());

// ─── SOCKET.IO ───────────────────────────────────────────────────
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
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

// ─── CATCH-ALL — Serve index.html for all routes ─────────────────
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// ─── START SERVER ────────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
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
