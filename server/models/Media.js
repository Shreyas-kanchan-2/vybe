const mongoose = require('mongoose');

const mediaSchema = new mongoose.Schema({
  id: {
    type: String,
    required: true,
    unique: true
  },
  originalName: {
    type: String,
    required: true
  },
  filePath: {
    type: String,
    default: null
  },
  thumbnailPath: {
    type: String,
    default: null
  },
  mimeType: {
    type: String,
    required: true
  },
  viewOnce: {
    type: Boolean,
    default: false
  },
  expiresAt: {
    type: Date,
    required: true
  },
  senderSocketId: {
    type: String,
    default: null
  },
  recipientSocketId: {
    type: String,
    default: null
  },
  roomId: {
    type: String,
    default: null
  },
  status: {
    type: String,
    enum: ['active', 'viewed', 'expired', 'reported'],
    default: 'active'
  },
  viewed: {
    type: Boolean,
    default: false
  },
  viewedAt: {
    type: Date,
    default: null
  },
  reported: {
    type: Boolean,
    default: false
  },
  reports: [
    {
      reporterIp: String,
      reason: String,
      timestamp: {
        type: Date,
        default: Date.now
      }
    }
  ],
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// Create index for expiresAt to facilitate fast queries by the GC cleanup job
mediaSchema.index({ expiresAt: 1 });
mediaSchema.index({ status: 1 });
mediaSchema.index({ createdAt: 1 }); // GC cleanup job queries by createdAt
mediaSchema.index({ status: 1, expiresAt: 1 }); // Compound index for GC active+expired query

module.exports = mongoose.model('Media', mediaSchema);
