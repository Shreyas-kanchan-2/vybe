// mediaStore.js — MongoDB-driven temporary media store & file cleanup manager
const fs = require('fs');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const Media = require('./models/Media');

// Local directory for temporary uploads
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'temp');

// Ensure upload directory exists
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

/**
 * Register uploaded media files in the DB.
 */
async function registerMedia({ file, thumbnailFile, viewOnce, expirySeconds, senderSocketId, roomId, nsfw = false, nsfwScore = 0 }) {
  const mediaId = uuidv4();
  const now = Date.now();
  const expiresAt = now + (expirySeconds * 1000);

  const mediaRecord = new Media({
    id: mediaId,
    originalName: file.originalname,
    filePath: file.path,
    thumbnailPath: thumbnailFile ? thumbnailFile.path : null,
    mimeType: file.mimetype,
    viewOnce: !!viewOnce,
    expiresAt: new Date(expiresAt),
    senderSocketId,
    roomId,
    nsfw,
    nsfwScore,
    status: 'active',
    viewed: false,
    createdAt: new Date(now)
  });

  await mediaRecord.save();
  console.log(`[MediaStore DB] Registered media: ${mediaId} (ViewOnce: ${viewOnce}, Expires in: ${expirySeconds}s, NSFW: ${nsfw})`);
  return mediaRecord;
}

/**
 * Retrieve media metadata by ID.
 * For viewOnce media, also returns records with status 'viewed' so callers
 * can distinguish "not found" from "already viewed".
 */
async function getMedia(mediaId) {
  const media = await Media.findOne({ id: mediaId });
  if (!media) return null;

  // Check if expired
  if (Date.now() > media.expiresAt.getTime()) {
    await expireMedia(mediaId);
    return null;
  }

  // For viewOnce media, allow callers to see 'viewed' status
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
 */
async function setRecipient(mediaId, recipientSocketId) {
  const media = await Media.findOne({ id: mediaId });
  if (!media) return false;
  media.recipientSocketId = recipientSocketId;
  await media.save();
  console.log(`[MediaStore DB] Recipient set for media ${mediaId}: ${recipientSocketId}`);
  return true;
}

/**
 * Mark a media file as viewed and schedule immediate deletion of the file.
 * Used for non-viewOnce media. For viewOnce, use atomicViewMedia() instead.
 */
async function viewMedia(mediaId) {
  const media = await Media.findOne({ id: mediaId });
  if (!media) return false;

  media.viewedAt = new Date();

  if (media.viewOnce) {
    media.status = 'viewed';
    media.viewed = true;
    deletePhysicalFiles(media);
  }
  await media.save();

  return true;
}

/**
 * Atomically authorize and consume a viewOnce media view.
 */
async function atomicViewMedia(mediaId, requesterSocketId) {
  const media = await Media.findOne({ id: mediaId });
  if (!media) return 'not_found';

  // Check expiry
  if (Date.now() > media.expiresAt.getTime()) {
    await expireMedia(mediaId);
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

  // Verify requester is the intended recipient
  if (media.recipientSocketId && requesterSocketId !== media.recipientSocketId) {
    return 'not_recipient';
  }

  // Consume
  const savedFilePath = media.filePath;
  const savedThumbnailPath = media.thumbnailPath;
  const mimeType = media.mimeType;

  media.viewed = true;
  media.viewedAt = new Date();
  media.status = 'viewed';
  await media.save();

  console.log(`[MediaStore DB] ViewOnce authorized: ${mediaId} by ${requesterSocketId}`);
  return { result: 'ok', filePath: savedFilePath, thumbnailPath: savedThumbnailPath, mimeType };
}

/**
 * Mark media as expired and clean up physical files.
 */
async function expireMedia(mediaId) {
  const media = await Media.findOne({ id: mediaId });
  if (!media) return;

  media.status = 'expired';
  deletePhysicalFiles(media);
  await media.save();
  console.log(`[MediaStore DB] Media expired: ${mediaId}`);
}

/**
 * Report a media item.
 */
async function reportMedia(mediaId, reporterIp, reason) {
  const media = await Media.findOne({ id: mediaId });
  if (!media) return false;

  media.reported = true;
  media.status = 'reported'; // Still readable by admin, but flagged in chat
  media.reports.push({
    reporterIp,
    reason,
    timestamp: new Date()
  });
  await media.save();
  console.log(`[MediaStore DB] 🚩 Media reported: ${mediaId}. Reason: ${reason}`);
  return true;
}

/**
 * Delete a media item permanently (admin action or cleanup).
 */
async function deleteMediaPermanently(mediaId) {
  const media = await Media.findOne({ id: mediaId });
  if (!media) return false;

  deletePhysicalFiles(media);
  await Media.deleteOne({ id: mediaId });
  console.log(`[MediaStore DB] Permanently deleted media from store: ${mediaId}`);
  return true;
}

/**
 * Get all active and reported media records (for admin dashboard).
 */
async function getAllMediaRecords() {
  return await Media.find({});
}

/**
 * Helper to delete physical files from the local disk.
 */
function deletePhysicalFiles(media) {
  try {
    if (media.filePath && fs.existsSync(media.filePath)) {
      fs.unlinkSync(media.filePath);
      console.log(`[MediaStore DB] Deleted main media file: ${media.filePath}`);
      media.filePath = null;
    }
    if (media.thumbnailPath && fs.existsSync(media.thumbnailPath)) {
      fs.unlinkSync(media.thumbnailPath);
      console.log(`[MediaStore DB] Deleted thumbnail file: ${media.thumbnailPath}`);
      media.thumbnailPath = null;
    }
  } catch (err) {
    console.error(`[MediaStore DB] Error deleting physical files for ${media.id}:`, err);
  }
}

// ─── SCHEDULED CLEANUP JOB ───────────────────────────────────────────
// Run every 30 seconds to clean up expired media files from the database and disk
setInterval(async () => {
  try {
    const now = new Date();
    
    // 1. Find and expire all active media whose expiry has passed
    const expiredMedia = await Media.find({ status: 'active', expiresAt: { $lt: now } });
    for (const media of expiredMedia) {
      media.status = 'expired';
      deletePhysicalFiles(media);
      await media.save();
      console.log(`[MediaStore GC] Expired and deleted files for media ID: ${media.id}`);
    }

    // 2. Prune old records (older than 24 hours) from the database entirely to prevent document bloat
    const pruneThreshold = new Date(Date.now() - 24 * 60 * 60 * 1000);
    
    // Fetch and delete files for anything we are about to delete
    const oldMedia = await Media.find({ createdAt: { $lt: pruneThreshold } });
    for (const media of oldMedia) {
      deletePhysicalFiles(media);
    }
    
    const deleteCount = await Media.deleteMany({ createdAt: { $lt: pruneThreshold } });
    if (deleteCount.deletedCount > 0) {
      console.log(`[MediaStore GC] Pruned ${deleteCount.deletedCount} old media database records.`);
    }

  } catch (err) {
    console.error('[MediaStore GC] Error during cleanup job:', err);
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
