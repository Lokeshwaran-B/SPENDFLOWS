import express from 'express';
import mongoose from 'mongoose';
import { User } from '../models/User.js';
import { Project } from '../models/Project.js';
import { Expense } from '../models/Expense.js';
import { AudioSession } from '../models/AudioSession.js';
import { toSafeUser } from '../utils/auth.js';
import {
  calculateProjectBudgetSummary,
  recalculateProjectBudget
} from '../services/budgetService.js';
import { removeApprovedExpenseProof } from '../services/paymentProofCleanup.js';

async function resolveExpenses(query) {
  let current = query;
  if (current && typeof current.populate === 'function') {
    current = current
      .populate('employeeId', 'name email department')
      .populate('projectId', 'name code status budget remainingBudget')
      .populate('audioSessionId', 'sessionCode status uploadedAt audioDeleted')
      .populate('reviewedBy', 'name email');
  }
  if (current && typeof current.sort === 'function') {
    current = current.sort({ createdAt: -1, expenseDate: -1 });
  }
  return await current;
}

async function resolveSorted(query, sortSpec = { createdAt: -1 }) {
  let current = query;
  if (current && typeof current.sort === 'function') {
    current = current.sort(sortSpec);
  }
  return await current;
}

async function resolveProjectsWithPopulate(query) {
  let current = query;
  if (current && typeof current.populate === 'function') {
    current = current.populate('assignedEmployees', 'name email department');
  }
  if (current && typeof current.sort === 'function') {
    current = current.sort({ createdAt: -1 });
  }
  return await current;
}

/**
 * Creates admin-only routes protected by JWT auth and admin role middleware.
 */
export function createAdminRouter({
  UserModel = User,
  ProjectModel = Project,
  ExpenseModel = Expense,
  AudioSessionModel = AudioSession,
  paymentProofStorageDir,
  paymentProofCleanupFn = removeApprovedExpenseProof,
  blobClient,
  requireAuth,
  requireRole
}) {
  const router = express.Router();

  router.use(requireAuth, requireRole('admin'));

  async function applyExpenseDecision({
    expenseId,
    decision,
    adminUser,
    note = '',
    rejectionReason = '',
    session
  }) {
    if (!mongoose.Types.ObjectId.isValid(expenseId)) {
      throw Object.assign(new Error('Invalid expense ID'), { statusCode: 400 });
    }

    let expenseQuery = ExpenseModel.findById(expenseId);
    if (session && typeof expenseQuery?.session === 'function') {
      expenseQuery = expenseQuery.session(session);
    }
    const expense = await expenseQuery;
    if (!expense || expense.isDeleted) {
      throw Object.assign(new Error('Expense record not found'), { statusCode: 404 });
    }

    if (expense.status !== 'pending') {
      throw Object.assign(
        new Error(`Expense "${expense.description || expense.name}" has already been ${expense.status}`),
        { statusCode: 400 }
      );
    }

    const now = new Date();
    if (decision === 'approve') {
      expense.status = 'approved';
      expense.rejectionReason = '';
      expense.reviewedBy = adminUser.id;
      expense.reviewedAt = now;
      expense.proofCleanupPending = Boolean(expense.proofFilename);
      expense.auditHistory.push({
        action: 'approved',
        actorId: adminUser.id,
        actorRole: 'admin',
        note: note || 'Approved by admin',
        changes: { fromStatus: 'pending', toStatus: 'approved' },
        timestamp: now
      });
    } else {
      const trimmedReason = typeof rejectionReason === 'string' ? rejectionReason.trim() : '';
      if (!trimmedReason) {
        throw Object.assign(new Error('A rejection reason is required'), { statusCode: 400 });
      }
      expense.status = 'rejected';
      expense.rejectionReason = trimmedReason;
      expense.reviewedBy = adminUser.id;
      expense.reviewedAt = now;
      expense.auditHistory.push({
        action: 'rejected',
        actorId: adminUser.id,
        actorRole: 'admin',
        note: trimmedReason,
        changes: { fromStatus: 'pending', toStatus: 'rejected', rejectionReason: trimmedReason },
        timestamp: now
      });
    }

    if (session) {
      await expense.save({ session });
    } else {
      await expense.save();
    }
    return expense;
  }

  async function applyExpenseDecisions(decisions) {
    const applyAll = async (session) => {
      const updatedExpenses = [];
      const affectedProjectIds = new Set();
      for (const decision of decisions) {
        const updated = await applyExpenseDecision({ ...decision, session });
        updatedExpenses.push(updated);
        affectedProjectIds.add(String(updated.projectId));
      }

      const projectBudgets = {};
      for (const projectId of affectedProjectIds) {
        projectBudgets[projectId] = await recalculateProjectBudget(projectId, {
          ProjectModel,
          ExpenseModel,
          session
        });
      }
      return { updatedExpenses, projectBudgets };
    };

    const canUseMongoTx =
      mongoose.connection?.readyState === 1 &&
      ExpenseModel.db === mongoose.connection &&
      ProjectModel.db === mongoose.connection;
    if (!canUseMongoTx) return applyAll(null);

    const mongoSession = await mongoose.startSession();
    try {
      let result;
      await mongoSession.withTransaction(async () => {
        result = await applyAll(mongoSession);
      });
      return result;
    } finally {
      await mongoSession.endSession();
    }
  }

  async function cleanupApprovedProofs(expenses) {
    for (const expense of expenses) {
      if (expense.status === 'approved' && expense.proofFilename) {
        await paymentProofCleanupFn(expense, {
          ExpenseModel,
          directory: paymentProofStorageDir,
          blobClient
        });
      }
    }
  }

  router.get('/expenses', async (req, res, next) => {
    try {
      const filter = { isDeleted: false };

      if (req.query.employeeId) {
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

      if (req.query.status && ['pending', 'approved', 'rejected'].includes(req.query.status)) {
        filter.status = req.query.status;
      }

      if (req.query.submissionSource && ['voice', 'manual'].includes(req.query.submissionSource)) {
        filter.submissionSource = req.query.submissionSource;
      }

      if (req.query.category && typeof req.query.category === 'string') {
        filter.category = req.query.category.trim();
      }

      if (req.query.month && typeof req.query.month === 'string') {
        const monthMatch = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(req.query.month.trim());
        if (!monthMatch) {
          return res.status(400).json({ ok: false, error: 'Invalid month filter (expected YYYY-MM)' });
        }
        const year = Number(monthMatch[1]);
        const monthIndex = Number(monthMatch[2]) - 1;
        filter.expenseDate = {
          $gte: new Date(year, monthIndex, 1, 0, 0, 0, 0),
          $lte: new Date(year, monthIndex + 1, 0, 23, 59, 59, 999)
        };
      } else if (req.query.startDate || req.query.endDate) {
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

      const expenses = await resolveExpenses(ExpenseModel.find(filter));
      return res.status(200).json({
        ok: true,
        expenses
      });
    } catch (err) {
      return next(err);
    }
  });

  router.patch('/expenses/:id/approve', async (req, res, next) => {
    try {
      const note = typeof req.body?.note === 'string' ? req.body.note.trim() : '';
      const { updatedExpenses, projectBudgets } = await applyExpenseDecisions([
        {
          expenseId: req.params.id,
          decision: 'approve',
          adminUser: req.user,
          note
        }
      ]);
      const expense = updatedExpenses[0];
      await cleanupApprovedProofs(updatedExpenses);

      const populated = await resolveExpenses(ExpenseModel.find({ _id: expense._id }));
      return res.status(200).json({
        ok: true,
        expense: populated[0] || expense,
        projectBudget: projectBudgets[String(expense.projectId)]
      });
    } catch (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({ ok: false, error: err.message });
      }
      return next(err);
    }
  });

  router.patch('/expenses/:id/reject', async (req, res, next) => {
    try {
      const rejectionReason =
        typeof req.body?.rejectionReason === 'string' ? req.body.rejectionReason.trim() : '';
      const { updatedExpenses, projectBudgets } = await applyExpenseDecisions([
        {
          expenseId: req.params.id,
          decision: 'reject',
          adminUser: req.user,
          rejectionReason
        }
      ]);
      const expense = updatedExpenses[0];

      const populated = await resolveExpenses(ExpenseModel.find({ _id: expense._id }));
      return res.status(200).json({
        ok: true,
        expense: populated[0] || expense,
        projectBudget: projectBudgets[String(expense.projectId)]
      });
    } catch (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({ ok: false, error: err.message });
      }
      return next(err);
    }
  });

  router.patch('/expenses/bulk-review', async (req, res, next) => {
    try {
      const { expenseIds, decision, note = '', rejectionReason = '' } = req.body || {};
      if (!Array.isArray(expenseIds) || expenseIds.length === 0) {
        return res.status(400).json({ ok: false, error: 'Select at least one expense to review' });
      }
      if (!['approve', 'reject'].includes(decision)) {
        return res.status(400).json({ ok: false, error: 'Decision must be approve or reject' });
      }
      if (decision === 'reject' && (!rejectionReason || !String(rejectionReason).trim())) {
        return res.status(400).json({ ok: false, error: 'A rejection reason is required' });
      }

      const { updatedExpenses, projectBudgets } = await applyExpenseDecisions(
        expenseIds.map((expenseId) => ({
          expenseId,
          decision,
          adminUser: req.user,
          note: typeof note === 'string' ? note.trim() : '',
          rejectionReason: typeof rejectionReason === 'string' ? rejectionReason.trim() : ''
        }))
      );
      if (decision === 'approve') await cleanupApprovedProofs(updatedExpenses);

      return res.status(200).json({
        ok: true,
        updatedCount: updatedExpenses.length,
        expenses: updatedExpenses,
        projectBudgets
      });
    } catch (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({ ok: false, error: err.message });
      }
      return next(err);
    }
  });

  router.get('/audio-expenses/:sessionId', async (req, res, next) => {
    try {
      const { sessionId } = req.params;
      let session = null;
      if (mongoose.Types.ObjectId.isValid(sessionId)) {
        session = await AudioSessionModel.findById(sessionId);
      }
      if (!session) {
        session = await AudioSessionModel.findOne({ sessionCode: sessionId });
      }
      if (!session) {
        return res.status(404).json({ ok: false, error: 'Audio session not found' });
      }

      if (typeof session.populate === 'function') {
        await session.populate('employeeId', 'name email department');
        await session.populate('projectId', 'name code budget remainingBudget');
      }

      const expenses = await resolveExpenses(
        ExpenseModel.find({ audioSessionId: session._id, isDeleted: false })
      );

      const projectBudget = session.projectId
        ? await calculateProjectBudgetSummary(session.projectId, { ExpenseModel })
        : null;

      return res.status(200).json({
        ok: true,
        session,
        expenses,
        projectBudget
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/projects', async (_req, res, next) => {
    try {
      const projects = await resolveProjectsWithPopulate(ProjectModel.find({}));
      const enriched = await Promise.all(
        projects.map(async (project) => {
          const summary = await calculateProjectBudgetSummary(project, { ExpenseModel });
          const plain = typeof project.toObject === 'function' ? project.toObject() : { ...project };
          return {
            ...plain,
            ...summary
          };
        })
      );
      return res.status(200).json({
        ok: true,
        projects: enriched
      });
    } catch (err) {
      return next(err);
    }
  });

  router.post('/projects', async (req, res, next) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      const code = typeof req.body?.code === 'string' ? req.body.code.trim().toUpperCase() : '';
      const description =
        typeof req.body?.description === 'string' ? req.body.description.trim() : '';
      const budget = Number(req.body?.budget);
      const assignedEmployees = Array.isArray(req.body?.assignedEmployees)
        ? req.body.assignedEmployees.filter((id) => mongoose.Types.ObjectId.isValid(id))
        : [];

      if (!name || !code) {
        return res.status(400).json({ ok: false, error: 'Project name and code are required' });
      }
      if (!Number.isFinite(budget) || budget < 0) {
        return res.status(400).json({ ok: false, error: 'Project budget must be a non-negative number' });
      }

      const project = await ProjectModel.create({
        name,
        code,
        description,
        budget,
        remainingBudget: budget,
        availableBudgetAfterPending: budget,
        assignedEmployees,
        createdBy: req.user.id,
        status: 'active'
      });

      return res.status(201).json({
        ok: true,
        project
      });
    } catch (err) {
      if (err?.code === 11000) {
        return res.status(409).json({ ok: false, error: 'A project with this code already exists' });
      }
      return next(err);
    }
  });

  router.patch('/projects/:id/assign', async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!mongoose.Types.ObjectId.isValid(id)) {
        return res.status(400).json({ ok: false, error: 'Invalid project ID' });
      }

      const employeeIds = Array.isArray(req.body?.assignedEmployees)
        ? req.body.assignedEmployees.filter((empId) => mongoose.Types.ObjectId.isValid(empId))
        : null;
      if (!employeeIds) {
        return res.status(400).json({ ok: false, error: 'assignedEmployees array is required' });
      }

      const project = await ProjectModel.findByIdAndUpdate(
        id,
        { $set: { assignedEmployees: employeeIds } },
        { new: true }
      ).populate('assignedEmployees', 'name email department');

      if (!project) {
        return res.status(404).json({ ok: false, error: 'Project not found' });
      }

      const summary = await calculateProjectBudgetSummary(project, { ExpenseModel });
      return res.status(200).json({
        ok: true,
        project: {
          ...project.toObject(),
          ...summary
        }
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/users', async (_req, res, next) => {
    try {
      const users = await resolveSorted(UserModel.find({}));
      return res.status(200).json({
        ok: true,
        users: users.map(toSafeUser)
      });
    } catch (err) {
      return next(err);
    }
  });

  router.get('/dashboard', async (_req, res, next) => {
    try {
      const [users, rawProjects, expenses] = await Promise.all([
        resolveSorted(UserModel.find({})),
        resolveProjectsWithPopulate(ProjectModel.find({})),
        resolveExpenses(ExpenseModel.find({ isDeleted: false }))
      ]);

      const projects = await Promise.all(
        rawProjects.map(async (project) => {
          const summary = await calculateProjectBudgetSummary(project, { ExpenseModel });
          const plain = typeof project.toObject === 'function' ? project.toObject() : { ...project };
          return {
            ...plain,
            ...summary
          };
        })
      );

      let audioSessions = [];
      if (AudioSessionModel !== AudioSession || mongoose.connection.readyState === 1) {
        let sessionsQuery = AudioSessionModel.find({});
        if (sessionsQuery && typeof sessionsQuery.populate === 'function') {
          sessionsQuery = sessionsQuery
            .populate('employeeId', 'name email')
            .populate('projectId', 'name code');
        }
        if (sessionsQuery && typeof sessionsQuery.sort === 'function') {
          sessionsQuery = sessionsQuery.sort({ uploadedAt: -1 });
        }
        audioSessions = await sessionsQuery;
      }

      const employees = users.filter((u) => u.role === 'employee');
      const pendingExpenses = expenses.filter((e) => e.status === 'pending');

      return res.status(200).json({
        ok: true,
        summary: {
          employeesCount: employees.length,
          projectsCount: projects.length,
          expensesCount: expenses.length,
          pendingCount: pendingExpenses.length,
          pendingAmount: pendingExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0)
        },
        employees: employees.map(toSafeUser),
        projects,
        expenses,
        audioSessions
      });
    } catch (err) {
      return next(err);
    }
  });

  return router;
}
