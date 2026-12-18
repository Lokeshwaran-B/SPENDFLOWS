import mongoose from 'mongoose';

const extractedExpenseDraftSchema = new mongoose.Schema(
  {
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
    description: {
      type: String,
      required: true,
      trim: true
    },
    expenseDate: {
      type: Date,
      required: true
    },
    uncertain: {
      type: Boolean,
      default: false
    },
    uncertaintyReason: {
      type: String,
      default: '',
      trim: true
    }
  },
  { _id: false }
);

const audioSessionSchema = new mongoose.Schema(
  {
    sessionCode: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true
    },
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
    idempotencyKey: {
      type: String,
      default: null,
      trim: true
    },
    confirmIdempotencyKey: {
      type: String,
      default: null,
      trim: true
    },
    originalFilename: {
      type: String,
      default: '',
      trim: true
    },
    mimeType: {
      type: String,
      required: true,
      trim: true
    },
    fileSizeBytes: {
      type: Number,
      required: true,
      min: 1
    },
    tempFilePath: {
      type: String,
      default: ''
    },
    audioDeleted: {
      type: Boolean,
      default: false
    },
    audioDeletedAt: {
      type: Date,
      default: null
    },
    audioDeletionError: {
      type: String,
      default: ''
    },
    status: {
      type: String,
      enum: ['uploaded', 'processing', 'extracted', 'confirming', 'confirmed', 'failed'],
      default: 'uploaded',
      index: true
    },
    transcript: {
      type: String,
      default: ''
    },
    detectedLanguages: {
      type: [String],
      default: []
    },
    extractedExpenses: {
      type: [extractedExpenseDraftSchema],
      default: []
    },
    extractedTotalAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    uncertainFlags: {
      type: [String],
      default: []
    },
    confirmedExpenseIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Expense'
      }
    ],
    errorMessage: {
      type: String,
      default: ''
    },
    uploadedAt: {
      type: Date,
      default: Date.now
    },
    processedAt: {
      type: Date,
      default: null
    },
    confirmedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete ret.tempFilePath;
        delete ret.__v;
        return ret;
      }
    }
  }
);

audioSessionSchema.index(
  { employeeId: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } }
);

export const AudioSession =
  mongoose.models.AudioSession || mongoose.model('AudioSession', audioSessionSchema);
