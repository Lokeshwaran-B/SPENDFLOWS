import mongoose from 'mongoose';

const auditEntrySchema = new mongoose.Schema(
  {
    action: {
      type: String,
      enum: ['created', 'updated', 'approved', 'rejected', 'deleted'],
      required: true
    },
    actorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    actorRole: {
      type: String,
      enum: ['employee', 'admin'],
      required: true
    },
    note: {
      type: String,
      default: ''
    },
    changes: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    timestamp: {
      type: Date,
      default: Date.now
    }
  },
  { _id: false }
);

const expenseSchema = new mongoose.Schema(
  {
    employeeId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    projectId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Project',
      required: true,
      index: true
    },
    name: {
      type: String,
      required: true,
      trim: true
    },
    paymentType: {
      type: String,
      enum: ['UPI / GPay', 'Cash', 'Bank Transfer', 'Card', 'Other'],
      default: 'Other',
      required: true
    },
    category: {
      type: String,
      required: true,
      trim: true
    },
    amount: {
      type: Number,
      required: true,
      min: 0
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true
    },
    expenseDate: {
      type: Date,
      required: true,
      index: true
    },
    description: {
      type: String,
      default: '',
      trim: true
    },
    submissionSource: {
      type: String,
      enum: ['voice', 'manual'],
      default: 'voice',
      index: true
    },
    proofUrl: {
      type: String,
      default: ''
    },
    proofMimeType: {
      type: String,
      default: ''
    },
    proofFilename: {
      type: String,
      default: ''
    },
    proofOriginalName: {
      type: String,
      default: ''
    },
    proofSize: {
      type: Number,
      default: 0
    },
    proofUploadedAt: {
      type: Date,
      default: null
    },
    proofRemovedAt: {
      type: Date,
      default: null
    },
    proofCleanupPending: {
      type: Boolean,
      default: false
    },
    proofCleanupAttempts: {
      type: Number,
      default: 0,
      min: 0
    },
    missingProofReason: {
      type: String,
      default: '',
      trim: true
    },
    flaggedForReview: {
      type: Boolean,
      default: false
    },
    uncertaintyReason: {
      type: String,
      default: '',
      trim: true
    },
    audioSessionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AudioSession',
      default: null,
      index: true
    },
    voiceBatchId: {
      type: String,
      default: null,
      index: true
    },
    transcript: {
      type: String,
      default: ''
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
      index: true
    },
    rejectionReason: {
      type: String,
      default: '',
      trim: true
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    reviewedAt: {
      type: Date,
      default: null
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true
    },
    auditHistory: {
      type: [auditEntrySchema],
      default: []
    }
  },
  {
    timestamps: true
  }
);

export const Expense = mongoose.models.Expense || mongoose.model('Expense', expenseSchema);
