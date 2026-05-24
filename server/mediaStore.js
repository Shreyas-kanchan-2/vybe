// mediaStore.js — In-memory temporary media metadata store & file cleanup manager
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

// In-memory metadata store
// Structure: mediaId -> { id, originalName, filePath, thumbnailPath, mimeType, viewOnce, expiresAt, nsfw, nsfwScore, senderSocketId, roomId, status ('active' | 'viewed' | 'expired' | 'reported'), reported, reports: [], createdAt }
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
    roomId,
    nsfw,
    nsfwScore,
    status: 'active',
    reported: false,
    reports: [],
    createdAt: now
  };

  store.set(mediaId, mediaRecord);
  console.log(`[MediaStore] Registered media: ${mediaId} (ViewOnce: ${viewOnce}, Expires in: ${expirySeconds}s, NSFW: ${nsfw})`);
  return mediaRecord;
}

/**
 * Retrieve active media metadata by ID.
 * Validates expiration and status.
 */
function getMedia(mediaId) {
  const media = store.get(mediaId);
  if (!media) return null;

  // Check if expired
  if (Date.now() > media.expiresAt) {
    expireMedia(mediaId);
    return null;
  }

  // Check status
  if (media.status !== 'active' && media.status !== 'reported') {
    return null;
  }

  return media;
}

/**
 * Mark a media file as viewed and schedule immediate deletion of the file.
 */
function viewMedia(mediaId) {
  const media = store.get(mediaId);
  if (!media) return false;

  media.viewedAt = Date.now();

  // If view-once, mark as viewed and delete physical files immediately
  if (media.viewOnce) {
    media.status = 'viewed';
    deletePhysicalFiles(media);
  }

  return true;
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
  expireMedia,
  reportMedia,
  deleteMediaPermanently,
  getAllMediaRecords,
  UPLOAD_DIR
};
