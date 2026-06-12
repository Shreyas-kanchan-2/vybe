const http = require('http');
const { Server } = require('socket.io');
const { io: Client } = require('socket.io-client');
const assert = require('assert');

// Stub socialController methods BEFORE loading socket.js to avoid MongoDB connection requirements
const socialController = require('../server/controllers/socialController');
socialController.findOrCreateUser = async (userId, username, moodPref) => {
  return { userId, username: username || 'MockUser', moodPreference: moodPref };
};
socialController.getVhomies = async (userId) => {
  return [];
};
socialController.getUnreadNotificationCount = async (userId) => {
  return 0;
};
socialController.updateUserProfile = async (userId, updates) => {
  return {};
};

const setupSockets = require('../server/socket');

const PORT = 4000;
let server;
let io;

// Capture log calls to verify specific debug tags
const capturedLogs = [];
const originalLog = console.log;
console.log = (...args) => {
  const msg = args.join(' ');
  capturedLogs.push(msg);
  originalLog.apply(console, args);
};

function delay(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function startServer() {
  server = http.createServer();
  io = new Server(server, {
    pingTimeout: 5000,
    pingInterval: 2000
  });
  setupSockets(io);
  return new Promise(resolve => server.listen(PORT, resolve));
}

async function stopServer() {
  io.close();
  return new Promise(resolve => server.close(resolve));
}

function createClient() {
  return Client(`http://localhost:${PORT}`, {
    transports: ['websocket'],
    forceNew: true
  });
}

function assertLogContains(tag) {
  const match = capturedLogs.some(log => log.includes(tag));
  assert.ok(match, `Expected log to contain tag: ${tag}`);
}

async function runTests() {
  console.log('\n🚀 Starting Socket.IO synchronization tests...\n');

  await startServer();

  try {
    // -------------------------------------------------------------
    // Test 1: Guest reconnect socket cleanup (username conflict)
    // -------------------------------------------------------------
    console.log('--- Test 1: Guest Reconnect Stale Socket Cleanup ---');
    const guest1 = createClient();
    await new Promise(resolve => guest1.on('connect', resolve));

    // Register guest1 with a stored username
    guest1.emit('register_username', { storedUsername: 'ChillGremlin_99', mood: 'silly' });
    const assigned1 = await new Promise(resolve => guest1.on('username_assigned', data => resolve(data.username)));
    assert.strictEqual(assigned1, 'ChillGremlin_99');

    // Spin up guest2 with the same username
    const guest2 = createClient();
    await new Promise(resolve => guest2.on('connect', resolve));

    let guest1Disconnected = false;
    guest1.on('disconnect', () => {
      guest1Disconnected = true;
    });

    guest2.emit('register_username', { storedUsername: 'ChillGremlin_99', mood: 'silly' });
    const assigned2 = await new Promise(resolve => guest2.on('username_assigned', data => resolve(data.username)));

    // Wait for guest1 to get disconnected proactively by the server
    await delay(200);

    assert.ok(guest1Disconnected, 'Stale guest socket (guest1) should have been proactively disconnected.');
    assert.strictEqual(assigned2, 'ChillGremlin_99', 'Reconnected guest should successfully claim the username.');
    assertLogContains('[STALE CLEANUP]');
    
    guest1.close();
    guest2.close();
    console.log('✅ Test 1 Passed!\n');

    // -------------------------------------------------------------
    // Test 2: Authenticated user reconnect socket cleanup (userId conflict)
    // -------------------------------------------------------------
    console.log('--- Test 2: Authenticated User Reconnect Stale Socket Cleanup ---');
    const userA = createClient();
    await new Promise(resolve => userA.on('connect', resolve));

    userA.emit('register_user', { userId: 'user_xyz', username: 'VybeLover' });
    await new Promise(resolve => userA.on('user_registered', resolve));

    const userB = createClient();
    await new Promise(resolve => userB.on('connect', resolve));

    let userADisconnected = false;
    userA.on('disconnect', () => {
      userADisconnected = true;
    });

    userB.emit('register_user', { userId: 'user_xyz', username: 'VybeLover' });
    await new Promise(resolve => userB.on('user_registered', resolve));

    await delay(200);

    assert.ok(userADisconnected, 'Stale authenticated socket (userA) should have been proactively disconnected.');
    assertLogContains('[STALE CLEANUP]');

    userA.close();
    userB.close();
    console.log('✅ Test 2 Passed!\n');

    // -------------------------------------------------------------
    // Test 3: Matchmaking room guard
    // -------------------------------------------------------------
    console.log('--- Test 3: Matchmaking Room Guard ---');
    const clientX = createClient();
    const clientY = createClient();
    const clientZ = createClient();

    await Promise.all([
      new Promise(resolve => clientX.on('connect', resolve)),
      new Promise(resolve => clientY.on('connect', resolve)),
      new Promise(resolve => clientZ.on('connect', resolve))
    ]);

    // Register usernames
    clientX.emit('register_username', { mood: 'hype' });
    const xName = await new Promise(resolve => clientX.on('username_assigned', data => resolve(data.username)));

    clientY.emit('register_username', { mood: 'hype' });
    const yName = await new Promise(resolve => clientY.on('username_assigned', data => resolve(data.username)));

    clientZ.emit('register_username', { mood: 'hype' });
    await new Promise(resolve => clientZ.on('username_assigned', resolve));

    // Match clientX and clientY
    clientX.emit('find_match', { mood: 'hype', mode: 'text', anonymous: false });
    clientY.emit('find_match', { mood: 'hype', mode: 'text', anonymous: false });

    const [matchX, matchY] = await Promise.all([
      new Promise(resolve => clientX.on('match_found', resolve)),
      new Promise(resolve => clientY.on('match_found', resolve))
    ]);

    assert.strictEqual(matchX.roomId, matchY.roomId, 'Client X and Y should be matched in the same room.');
    assertLogContains('[MATCH CREATED]');

    // Let Y listen for partner_disconnected
    let yPartnerDisconnected = false;
    clientY.on('partner_disconnected', () => {
      yPartnerDisconnected = true;
    });

    // Client X finds match again while in active room with Y (Room Guard should trigger)
    clientX.emit('find_match', { mood: 'hype', mode: 'text', anonymous: false });

    await delay(200);

    assert.ok(yPartnerDisconnected, 'Client Y should have been notified that Client X left.');
    assertLogContains('[MATCH DESTROYED]');
    assertLogContains('[PARTNER NOTIFIED]');

    // Now match Z
    clientZ.emit('find_match', { mood: 'hype', mode: 'text', anonymous: false });
    const matchZ = await new Promise(resolve => clientZ.on('match_found', resolve));
    
    // Client X should also find match with Z now
    const matchX2 = await new Promise(resolve => clientX.on('match_found', resolve));
    assert.strictEqual(matchZ.roomId, matchX2.roomId, 'Client X should match with Client Z in a new room.');

    clientX.close();
    clientY.close();
    clientZ.close();
    console.log('✅ Test 3 Passed!\n');

    // -------------------------------------------------------------
    // Test 4: Verify all log tags are present in capturedLogs
    // -------------------------------------------------------------
    console.log('--- Test 4: Verification of Audit Log Tags ---');
    
    const requiredTags = [
      '[SOCKET CONNECT]',
      '[SOCKET DISCONNECT]',
      '[MATCH CREATED]',
      '[MATCH DESTROYED]',
      '[PARTNER NOTIFIED]',
      '[QUEUE ADD]',
      '[QUEUE REMOVE]',
      '[STALE CLEANUP]'
    ];

    requiredTags.forEach(tag => {
      assertLogContains(tag);
      console.log(`Verified tag: ${tag} is logged correctly.`);
    });

    console.log('✅ Test 4 Passed!\n');

    console.log('🏆 All tests passed successfully!');
    process.exit(0);

  } catch (err) {
    console.error('❌ Assertion failed or error occurred during tests:', err);
    process.exit(1);
  } finally {
    await stopServer();
  }
}

runTests();
