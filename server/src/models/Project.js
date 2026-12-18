import mongoose from 'mongoose';

const projectSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true
    },
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true
    },
    description: {
      type: String,
      default: '',
      trim: true
    },
    budget: {
      type: Number,
      required: true,
      min: 0
    },
    approvedSpent: {
      type: Number,
      default: 0,
      min: 0
    },
    pendingReserved: {
      type: Number,
      default: 0,
      min: 0
    },
    rejectedAmount: {
      type: Number,
      default: 0,
      min: 0
    },
    remainingBudget: {
      type: Number,
      default: null
    },
    availableBudgetAfterPending: {
      type: Number,
      default: null
    },
    assignedEmployees: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        index: true
      }
    ],
    status: {
      type: String,
      enum: ['active', 'completed', 'archived'],
      default: 'active'
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  {
    timestamps: true
  }
);

export const Project = mongoose.models.Project || mongoose.model('Project', projectSchema);
