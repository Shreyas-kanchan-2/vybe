// mediaStore.js — In-memory temporary media metadata store & file cleanup manager
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

// In-memory metadata store
// Structure: mediaId -> { id, originalName, filePath, thumbnailPath, mimeType, viewOnce,
//   expiresAt, nsfw, nsfwScore, senderSocketId, recipientSocketId, roomId,
//   status ('active' | 'viewed' | 'expired' | 'reported'),
//   viewed, viewedAt, reported, reports: [], createdAt }
const store = new Map();

// Local directory for temporary uploads
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'temp');

// Ensure upload directory exists
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

/**
 * Register uploaded media files in the store.
 * @param {Object} file - Main media file object from multer
 * @param {Object} thumbnailFile - Thumbnail file object from multer (optional)
 * @param {boolean} viewOnce - Whether media is View Once
 * @param {number} expirySeconds - Expiry duration in seconds
 * @param {string} senderSocketId - Socket ID of sender
 * @param {string} roomId - Room ID of chat
 * @param {boolean} nsfw - Whether NSFW content was detected
 * @param {number} nsfwScore - Skin percentage or NSFW probability
 * @returns {Object} Created media metadata
 */
function registerMedia({ file, thumbnailFile, viewOnce, expirySeconds, senderSocketId, roomId, nsfw = false, nsfwScore = 0 }) {
  const mediaId = uuidv4();
  const now = Date.now();
  const expiresAt = now + (expirySeconds * 1000);

  const mediaRecord = {
    id: mediaId,
    originalName: file.originalname,
    filePath: file.path,
    thumbnailPath: thumbnailFile ? thumbnailFile.path : null,
    mimeType: file.mimetype,
    viewOnce: !!viewOnce,
    expiresAt,
    senderSocketId,
    recipientSocketId: null, // set later via setRecipient() once message is relayed
    roomId,
    nsfw,
    nsfwScore,
    status: 'active',
    viewed: false,
    viewedAt: null,
    reported: false,
    reports: [],
    createdAt: now
  };

  store.set(mediaId, mediaRecord);
  console.log(`[MediaStore] Registered media: ${mediaId} (ViewOnce: ${viewOnce}, Expires in: ${expirySeconds}s, NSFW: ${nsfw})`);
  return mediaRecord;
}

/**
 * Retrieve media metadata by ID.
 * For viewOnce media, also returns records with status 'viewed' so callers
 * can distinguish "not found" from "already viewed".
 * Returns null only when the record truly doesn't exist or has expired.
 */
function getMedia(mediaId) {
  const media = store.get(mediaId);
  if (!media) return null;

  // Check if expired
  if (Date.now() > media.expiresAt) {
    expireMedia(mediaId);
    return null;
  }

  // For viewOnce media, allow callers to see 'viewed' status so they can
  // return a proper "already viewed" error instead of a generic 404.
  if (media.viewOnce && media.status === 'viewed') {
    return media;
  }

  // For normal media, only return active/reported records
  if (media.status !== 'active' && media.status !== 'reported') {
    return null;
  }

  return media;
}

/**
 * Bind the recipient socket ID to a viewOnce media record.
 * Called from socket.js the moment the media message is relayed to the partner.
 * @param {string} mediaId
 * @param {string} recipientSocketId
 */
function setRecipient(mediaId, recipientSocketId) {
  const media = store.get(mediaId);
  if (!media) return false;
  media.recipientSocketId = recipientSocketId;
  console.log(`[MediaStore] Recipient set for media ${mediaId}: ${recipientSocketId}`);
  return true;
}

/**
 * Mark a media file as viewed and schedule immediate deletion of the file.
 * Used for non-viewOnce media. For viewOnce, use atomicViewMedia() instead.
 */
function viewMedia(mediaId) {
  const media = store.get(mediaId);
  if (!media) return false;

  media.viewedAt = Date.now();

  // If view-once, mark as viewed and delete physical files immediately
  if (media.viewOnce) {
    media.status = 'viewed';
    media.viewed = true;
    deletePhysicalFiles(media);
  }

  return true;
}

/**
 * Atomically authorize and consume a viewOnce media view.
 *
 * Returns one of:
 *   'not_found'      — mediaId doesn't exist or has expired
 *   'sender'         — requester is the sender (deny)
 *   'not_recipient'  — requester is neither sender nor recipient (deny)
 *   'already_viewed' — media was already opened (deny)
 *   'ok'             — authorized; files served, view consumed
 *
 * @param {string} mediaId
 * @param {string} requesterSocketId - socket.id of the requesting client
 * @returns {string} result code
 */
function atomicViewMedia(mediaId, requesterSocketId) {
  const media = store.get(mediaId);

  if (!media) return 'not_found';

  // Check expiry
  if (Date.now() > media.expiresAt) {
    expireMedia(mediaId);
    return 'not_found';
  }

  // Block the sender
  if (media.senderSocketId && requesterSocketId === media.senderSocketId) {
    return 'sender';
  }

  // If already viewed, deny everyone
  if (media.viewed || media.status === 'viewed') {
    return 'already_viewed';
  }

  // Verify requester is the intended recipient (if we know who they are)
  if (media.recipientSocketId && requesterSocketId !== media.recipientSocketId) {
    return 'not_recipient';
  }

  // ── Atomic consume ──
  // Save the file path BEFORE nulling it so the caller can read the buffer.
  const savedFilePath = media.filePath;
  const savedThumbnailPath = media.thumbnailPath;

  media.viewed = true;
  media.viewedAt = Date.now();
  media.status = 'viewed';
  // Do NOT delete files here — the caller must read the buffer first, then delete.

  console.log(`[MediaStore] ViewOnce authorized: ${mediaId} by ${requesterSocketId}`);
  return { result: 'ok', filePath: savedFilePath, thumbnailPath: savedThumbnailPath, mimeType: media.mimeType };
}

/**
 * Mark media as expired and clean up physical files.
 */
function expireMedia(mediaId) {
  const media = store.get(mediaId);
  if (!media) return;

  media.status = 'expired';
  deletePhysicalFiles(media);
  console.log(`[MediaStore] Media expired: ${mediaId}`);
}

/**
 * Report a media item.
 */
function reportMedia(mediaId, reporterIp, reason) {
  const media = store.get(mediaId);
  if (!media) return false;

  media.reported = true;
  media.status = 'reported'; // Still readable by admin, but flagged in chat
  media.reports.push({
    reporterIp,
    reason,
    timestamp: Date.now()
  });
  console.log(`[MediaStore] 🚩 Media reported: ${mediaId}. Reason: ${reason}`);
  return true;
}

/**
 * Delete a media item permanently (admin action or cleanup).
 */
function deleteMediaPermanently(mediaId) {
  const media = store.get(mediaId);
  if (!media) return false;

  deletePhysicalFiles(media);
  store.delete(mediaId);
  console.log(`[MediaStore] Permanently deleted media from store: ${mediaId}`);
  return true;
}

/**
 * Get all active and reported media records (for admin dashboard).
 */
function getAllMediaRecords() {
  return Array.from(store.values());
}

/**
 * Helper to delete physical files from the local disk.
 */
function deletePhysicalFiles(media) {
  try {
    if (media.filePath && fs.existsSync(media.filePath)) {
      fs.unlinkSync(media.filePath);
      console.log(`[MediaStore] Deleted main media file: ${media.filePath}`);
      media.filePath = null;
    }
    if (media.thumbnailPath && fs.existsSync(media.thumbnailPath)) {
      fs.unlinkSync(media.thumbnailPath);
      console.log(`[MediaStore] Deleted thumbnail file: ${media.thumbnailPath}`);
      media.thumbnailPath = null;
    }
  } catch (err) {
    console.error(`[MediaStore] Error deleting physical files for ${media.id}:`, err);
  }
}

// ─── SCHEDULED CLEANUP JOB ───────────────────────────────────────────
// Run every 30 seconds to clean up expired media files from the filesystem
setInterval(() => {
  const now = Date.now();
  let expiredCount = 0;
  let activeCount = 0;

  for (const [id, media] of store.entries()) {
    if (now > media.expiresAt && media.status === 'active') {
      expireMedia(id);
      expiredCount++;
    } else if (media.status === 'active') {
      activeCount++;
    }
    
    // Prune very old metadata entries (older than 24 hours) that are viewed/expired
    // to prevent memory leaks from long running servers
    if (now - media.createdAt > 24 * 60 * 60 * 1000) {
      deletePhysicalFiles(media);
      store.delete(id);
    }
  }

  if (expiredCount > 0) {
    console.log(`[MediaStore GC] Cleaned up ${expiredCount} expired media entries. Active media remaining: ${activeCount}`);
  }
}, 30000);

module.exports = {
  registerMedia,
  getMedia,
  viewMedia,
  atomicViewMedia,
  setRecipient,
  expireMedia,
  reportMedia,
  deleteMediaPermanently,
  getAllMediaRecords,
  UPLOAD_DIR
};
