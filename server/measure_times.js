const startTime = Date.now();

// Measure boot/require time
const requireStart = Date.now();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const mongoose = require('mongoose');
require('dotenv').config();
const requireEnd = Date.now();
console.log(`⏱  Module import (require) time: ${requireEnd - requireStart} ms`);

async function runAudit() {
  // 1. Socket.IO initialization time
  const socketStart = Date.now();
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server);
  const socketEnd = Date.now();
  console.log(`⏱  Socket.IO server creation time: ${socketEnd - socketStart} ms`);

  // 2. MongoDB connection time
  const mongoStart = Date.now();
  const mongoUri = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/vybe';
  console.log(`Connecting to MongoDB at: ${mongoUri}`);
  await mongoose.connect(mongoUri);
  const mongoEnd = Date.now();
  console.log(`⏱  MongoDB connection time: ${mongoEnd - mongoStart} ms`);

  // 3. Matchmaking join queue execution time
  const { joinQueue, getStats } = require('./matchmaking');
  const matchStart = Date.now();
  const matchResult = joinQueue('test_socket_id', 'hype', 'text', true);
  const matchEnd = Date.now();
  console.log(`⏱  First matchmaking queue join time: ${matchEnd - matchStart} ms`);
  console.log('Matchmaking Stats:', getStats());

  // 4. Server boot time
  const totalBootTime = Date.now() - startTime;
  console.log(`⏱  Total server boot time (including DB connection): ${totalBootTime} ms`);

  // Cleanup DB connection
  await mongoose.disconnect();
  console.log('Database disconnected.');
}

runAudit().catch(err => {
  console.error('Audit failed:', err);
});
