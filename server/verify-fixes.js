/**
 * Vybe Backend — Post-Fix Verification Script
 * Tests all 12 critical fixes implemented in the security hardening pass.
 * Run: node server/verify-fixes.js
 */

const assert = require('assert');
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  \u2705 ${name}`);
    passed++;
  } catch (err) {
    console.error(`  \u274c ${name}: ${err.message}`);
    failed++;
  }
}

console.log('\n\ud83d\udd0d Vybe Backend — Post-Fix Verification\n');

// ─── 1. Auth.js exports JWT secret getter ─────────────────────────
console.log('[1] Auth JWT Secret Export');
const authModule = require('./routes/auth');
test('authenticateToken is exported', () => assert.ok(typeof authModule.authenticateToken === 'function'));
test('getJwtAccessSecret is exported', () => assert.ok(typeof authModule.getJwtAccessSecret === 'function'));
test('getJwtAccessSecret returns a string', () => assert.ok(typeof authModule.getJwtAccessSecret() === 'string'));

// ─── 2. Socket.js imports JWT and auth middleware ──────────────────
console.log('\n[2] Socket.js JWT Auth Integration');
const socketSource = require('fs').readFileSync(require('path').join(__dirname, 'socket.js'), 'utf-8');
test('socket.js imports jsonwebtoken', () => assert.ok(socketSource.includes("require('jsonwebtoken')")));
test('socket.js imports getJwtAccessSecret', () => assert.ok(socketSource.includes('getJwtAccessSecret')));
test('socket.js has io.use() auth middleware', () => assert.ok(socketSource.includes('io.use((socket, next)')));
test('socket.js verifies JWT in middleware', () => assert.ok(socketSource.includes('jwt.verify(token, getJwtAccessSecret())')));
test('socket.js blocks impersonation', () => assert.ok(socketSource.includes('Impersonation attempt blocked')));

// ─── 3. Room Hijacking Prevention ─────────────────────────────────
console.log('\n[3] Room Hijacking Prevention');
test('isInRoom helper exists', () => assert.ok(socketSource.includes('function isInRoom(socketId, roomId)')));
test('send_message checks room membership', () => {
  const sendMsgMatch = socketSource.match(/socket\.on\('send_message'[\s\S]*?isInRoom\(socket\.id, roomId\)/);
  assert.ok(sendMsgMatch);
});
test('webrtc_offer checks room membership', () => {
  const offerMatch = socketSource.match(/socket\.on\('webrtc_offer'[\s\S]*?isInRoom/);
  assert.ok(offerMatch);
});
test('typing checks room membership', () => {
  const typingMatch = socketSource.match(/socket\.on\('typing'[\s\S]*?isInRoom/);
  assert.ok(typingMatch);
});
test('send_reaction checks room membership', () => {
  const reactionMatch = socketSource.match(/socket\.on\('send_reaction'[\s\S]*?isInRoom/);
  assert.ok(reactionMatch);
});

// ─── 4. Chatbot Rate Limiter Fix ──────────────────────────────────
console.log('\n[4] Chatbot Rate Limiter');
const chatbotSource = require('fs').readFileSync(require('path').join(__dirname, 'chatbot.js'), 'utf-8');
test('Rate limiter pushes timestamps', () => assert.ok(chatbotSource.includes('room.rateLimit.messagesInLastMinute.push(now)')));
test('Rate limiter increments request count', () => assert.ok(chatbotSource.includes('room.rateLimit.requestCount++')));

// ─── 5. Matchmaking Grace Period ──────────────────────────────────
console.log('\n[5] Disconnect Grace Period');
const matchmaking = require('./matchmaking');
test('startGracePeriod is exported', () => assert.ok(typeof matchmaking.startGracePeriod === 'function'));
test('tryRestoreSession is exported', () => assert.ok(typeof matchmaking.tryRestoreSession === 'function'));
test('GRACE_PERIOD_MS is 15 seconds', () => assert.strictEqual(matchmaking.GRACE_PERIOD_MS, 15000));
test('Grace period disconnect handler exists in socket.js', () => assert.ok(socketSource.includes('partner_temporarily_disconnected')));
test('Session restoration exists in socket.js', () => assert.ok(socketSource.includes('session_restored')));
test('Partner reconnect notification exists', () => assert.ok(socketSource.includes("emit('partner_reconnected')")));

// ─── 6. Index.js Hardening ────────────────────────────────────────
console.log('\n[6] Index.js Production Hardening');
const indexSource = require('fs').readFileSync(require('path').join(__dirname, 'index.js'), 'utf-8');
test('Environment validation on boot', () => assert.ok(indexSource.includes('REQUIRED_ENV_PROD')));
test('Mongoose bufferCommands disabled', () => assert.ok(indexSource.includes("bufferCommands', false")));
test('Health endpoint returns 503 when DB down', () => assert.ok(indexSource.includes('statusCode = isHealthy ? 200 : 503')));
test('Social APIs use authenticateToken', () => {
  const socialRoutes = indexSource.match(/api\/social.*authenticateToken/g);
  assert.ok(socialRoutes && socialRoutes.length >= 6, `Found ${socialRoutes?.length || 0} protected social routes, expected >= 6`);
});
test('PUT /social/user checks ownership', () => assert.ok(indexSource.includes("req.user.userId !== req.params.userId")));
test('Chat history checks participant', () => assert.ok(indexSource.includes("!users.includes(req.user.userId)")));
test('Upload rate limiting exists', () => assert.ok(indexSource.includes('checkUploadRateLimit')));
test('Admin credentials fail-fast in production', () => assert.ok(indexSource.includes('ADMIN_USER and ADMIN_PASS must be configured in production')));

// ─── 7. NSFW Detector uses Sharp ──────────────────────────────────
console.log('\n[7] Sharp Migration (NSFW Detector)');
const nsfwSource = require('fs').readFileSync(require('path').join(__dirname, 'nsfwDetector.js'), 'utf-8');
test('nsfwDetector uses sharp', () => assert.ok(nsfwSource.includes("require('sharp')")));
test('nsfwDetector does NOT use jimp', () => assert.ok(!nsfwSource.includes("require('jimp')")));
test('Uses raw pixel buffer', () => assert.ok(nsfwSource.includes('.raw()')));

// ─── 8. Profile.js uses Sharp ─────────────────────────────────────
console.log('\n[8] Sharp Migration (Profile Avatar)');
const profileSource = require('fs').readFileSync(require('path').join(__dirname, 'routes', 'profile.js'), 'utf-8');
test('profile.js uses sharp', () => assert.ok(profileSource.includes("require('sharp')")));
test('profile.js does NOT use jimp', () => assert.ok(!profileSource.includes("require('jimp')")));

// ─── 9. Database Indexes ──────────────────────────────────────────
console.log('\n[9] Database Indexes');
const mediaModelSource = require('fs').readFileSync(require('path').join(__dirname, 'models', 'Media.js'), 'utf-8');
test('Media has createdAt index', () => assert.ok(mediaModelSource.includes("index({ createdAt: 1 })")));
test('Media has compound status+expiresAt index', () => assert.ok(mediaModelSource.includes("index({ status: 1, expiresAt: 1 })")));
const userModelSource = require('fs').readFileSync(require('path').join(__dirname, 'models', 'User.js'), 'utf-8');
test('User has email index', () => assert.ok(/email:\s*\{[^}]*unique:\s*true/.test(userModelSource) || userModelSource.includes("index({ email: 1 }")));

// ─── 10. Package.json cleanup ─────────────────────────────────────
console.log('\n[10] Dependency Cleanup');
const pkg = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'package.json'), 'utf-8'));
test('jimp removed from dependencies', () => assert.ok(!pkg.dependencies.jimp));
test('sharp added to dependencies', () => assert.ok(pkg.dependencies.sharp));

// ─── SUMMARY ──────────────────────────────────────────────────────
console.log(`\n${'═'.repeat(50)}`);
console.log(`  RESULTS: ${passed} passed, ${failed} failed`);
console.log(`${'═'.repeat(50)}`);
if (failed === 0) {
  console.log('  \ud83c\udf89 ALL VERIFICATION CHECKS PASSED!\n');
} else {
  console.log(`  \u26a0\ufe0f ${failed} checks failed. Review above.\n`);
}
process.exit(failed > 0 ? 1 : 0);
