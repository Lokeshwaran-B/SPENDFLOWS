import express from 'express';
import mongoose from 'mongoose';
import { Expense } from '../models/Expense.js';
import {
  readPaymentProofBuffer,
  resolvePaymentProofPath,
  sanitizePaymentProofName
} from '../services/paymentProofStorage.js';
import { isBlobStorageConfigured } from '../services/blobStorage.js';

async function resolveExpenseList(query) {
  let current = query;
  if (current && typeof current.populate === 'function') {
    current = current
      .populate('projectId', 'name code status budget remainingBudget')
      .populate('audioSessionId', 'sessionCode status uploadedAt audioDeleted')
      .populate('reviewedBy', 'name email');
  }
  if (current && typeof current.sort === 'function') {
    current = current.sort({ expenseDate: -1, createdAt: -1 });
  }
  return await current;
}

async function resolveSingleExpense(query) {
  let current = query;
  if (current && typeof current.populate === 'function') {
    current = current
      .populate('projectId', 'name code status budget remainingBudget')
      .populate('audioSessionId', 'sessionCode status uploadedAt transcript audioDeleted')
      .populate('reviewedBy', 'name email')
      .populate('auditHistory.actorId', 'name email role');
  }
  return await current;
}

function summarizeExpenses(expenses) {
  return expenses.reduce(
    (acc, item) => {
      const amount = Number(item.amount) || 0;
      acc.totalCount += 1;
      acc.totalAmount += amount;
      if (item.status === 'pending') acc.pendingAmount += amount;
      if (item.status === 'approved') acc.approvedAmount += amount;
      if (item.status === 'rejected') acc.rejectedAmount += amount;
      return acc;
    },
    {
      totalCount: 0,
      totalAmount: 0,
      pendingAmount: 0,
      approvedAmount: 0,
      rejectedAmount: 0
    }
  );
}

/**
 * Creates expense read routes with strict employee ownership isolation and filtering.
 * @param {{ ExpenseModel?: typeof Expense, paymentProofStorageDir?: string, requireAuth: express.RequestHandler }} options
 */
export function createExpenseRouter({
  ExpenseModel = Expense,
  paymentProofStorageDir,
  blobClient,
  requireAuth
}) {
  const router = express.Router();

  router.use(requireAuth);

  router.get('/:id/payment-proof', async (req, res, next) => {
    try {
      if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
        return res.status(400).json({ ok: false, error: 'Invalid expense ID' });
      }

      const expense = await ExpenseModel.findById(req.params.id);
      if (!expense || expense.isDeleted) {
        return res.status(404).json({ ok: false, error: 'Expense record not found' });
      }

      const ownerId =
        expense.employeeId && typeof expense.employeeId === 'object' && expense.employeeId._id
          ? String(expense.employeeId._id)
          : String(expense.employeeId);
      if (req.user.role !== 'admin' && ownerId !== String(req.user.id)) {
        return res.status(403).json({
          ok: false,
          error: 'Forbidden: you can only access your own expense records'
        });
      }
      if (!expense.proofFilename) {
        return res.status(404).json({ ok: false, error: 'Payment proof not found' });
      }

      const safeName = sanitizePaymentProofName(expense.proofOriginalName);
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Cache-Control', 'private, no-store');

      if (!paymentProofStorageDir && (blobClient || isBlobStorageConfigured())) {
        try {
          const { buffer, contentType } = await readPaymentProofBuffer({
            filename: expense.proofFilename,
            directory: paymentProofStorageDir,
            blobClient
          });
          res.type(expense.proofMimeType || contentType || 'application/octet-stream');
          res.set('Content-Disposition', `attachment; filename="${safeName}"`);
          return res.status(200).send(buffer);
        } catch (err) {
          if (err?.code === 'ENOENT' || err?.name === 'BlobNotFoundError') {
            return res.status(404).json({ ok: false, error: 'Payment proof file not found' });
          }
          return next(err);
        }
      }

      const filePath = resolvePaymentProofPath(expense.proofFilename, paymentProofStorageDir);
      res.type(expense.proofMimeType || 'application/octet-stream');
      return res.download(
        filePath,
        safeName,
        (err) => {
          if (!err) return;
          if (res.headersSent) return next(err);
          if (err.code === 'ENOENT') {
            return res.status(404).json({ ok: false, error: 'Payment proof file not found' });
          }
          return next(err);
        }
      );
    } catch (err) {
      return next(err);
    }
  });

  router.get('/', async (req, res, next) => {
    try {
      const filter = { isDeleted: false };

      if (req.user.role === 'employee') {
        filter.employeeId = req.user.id;
      } else if (req.query.employeeId) {
        if (!mongoose.Types.ObjectId.isValid(req.query.employeeId)) {
          return res.status(400).json({ ok: false, error: 'Invalid employeeId filter' });
        }
        filter.employeeId = req.query.employeeId;
      }

      if (req.query.projectId) {
        if (!mongoose.Types.ObjectId.isValid(req.query.projectId)) {
          return res.status(400).json({ ok: false, error: 'Invalid projectId filter' });
        }
        filter.projectId = req.query.projectId;
      }

      if (req.query.category && typeof req.query.category === 'string') {
        filter.category = req.query.category.trim();
      }

      if (req.query.status && ['pending', 'approved', 'rejected'].includes(req.query.status)) {
        filter.status = req.query.status;
      }

      if (req.query.submissionSource && ['voice', 'manual'].includes(req.query.submissionSource)) {
        filter.submissionSource = req.query.submissionSource;
      }

      if (req.query.startDate || req.query.endDate) {
        filter.expenseDate = {};
        if (req.query.startDate) {
          const start = new Date(req.query.startDate);
          if (Number.isNaN(start.getTime())) {
            return res.status(400).json({ ok: false, error: 'Invalid startDate filter' });
          }
          filter.expenseDate.$gte = start;
        }
        if (req.query.endDate) {
          const end = new Date(req.query.endDate);
          if (Number.isNaN(end.getTime())) {
            return res.status(400).json({ ok: false, error: 'Invalid endDate filter' });
          }
          end.setHours(23, 59, 59, 999);
          filter.expenseDate.$lte = end;
        }
      }

      const expenses = await resolveExpenseList(ExpenseModel.find(filter));

      // Overall summary for this user (unfiltered totals so KPI cards always reflect full status breakdown)
      const baseScope =
        req.user.role === 'employee'
          ? { employeeId: req.user.id, isDeleted: false }
          : { isDeleted: false };
      const allScoped = await ExpenseModel.find(baseScope);
      const summary = summarizeExpenses(allScoped);

      return res.status(200).json({
        ok: true,
        expenses,
        summary
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({
          ok: false,
          error: 'Invalid expense ID'
        });
      }

      const expense = await resolveSingleExpense(ExpenseModel.findById(id));
      if (!expense || expense.isDeleted) {
        return res.status(404).json({
          ok: false,
          error: 'Expense record not found'
        });
      }

      const ownerId =
        expense.employeeId && typeof expense.employeeId === 'object' && expense.employeeId._id
          ? String(expense.employeeId._id)
          : String(expense.employeeId);

      if (req.user.role !== 'admin' && ownerId !== String(req.user.id)) {
        return res.status(403).json({
          ok: false,
          error: 'Forbidden: you can only access your own expense records'
        });
      }

      return res.status(200).json({
        ok: true,
        expense
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
