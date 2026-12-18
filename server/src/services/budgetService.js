import mongoose from 'mongoose';
import { Expense } from '../models/Expense.js';
import { Project } from '../models/Project.js';

/**
 * Computes authoritative project financial totals using MongoDB aggregation
 * over non-deleted expense records. Rejected expenses never reduce remaining budget.
 */
export async function calculateProjectBudgetSummary(
  project,
  { ExpenseModel = Expense, session = null } = {}
) {
  const projectId = project._id || project.id;
  const budget = Number(project.budget) || 0;

  let rows = [];
  if (typeof ExpenseModel.aggregate === 'function') {
    const matchId = mongoose.Types.ObjectId.isValid(String(projectId))
      ? new mongoose.Types.ObjectId(String(projectId))
      : projectId;
    let agg = ExpenseModel.aggregate([
      {
        $match: {
          projectId: matchId,
          isDeleted: false
        }
      },
      {
        $group: {
          _id: '$status',
          total: { $sum: '$amount' }
        }
      }
    ]);
    if (session && agg && typeof agg.session === 'function') {
      agg = agg.session(session);
    }
    rows = await agg;
  } else {
    const all = await ExpenseModel.find({ projectId: String(projectId), isDeleted: false });
    const sums = { approved: 0, pending: 0, rejected: 0 };
    for (const item of all) {
      if (sums[item.status] !== undefined) {
        sums[item.status] += Number(item.amount) || 0;
      }
    }
    rows = Object.entries(sums).map(([_id, total]) => ({ _id, total }));
  }

  const byStatus = { approved: 0, pending: 0, rejected: 0 };
  for (const row of rows) {
    if (row && byStatus[row._id] !== undefined) {
      byStatus[row._id] = Math.round((Number(row.total) || 0) * 100) / 100;
    }
  }

  const approvedSpent = byStatus.approved;
  const pendingReserved = byStatus.pending;
  const rejectedAmount = byStatus.rejected;
  const remainingBudget = Math.round((budget - approvedSpent) * 100) / 100;
  const availableBudgetAfterPending = Math.round((budget - approvedSpent - pendingReserved) * 100) / 100;

  return {
    projectId: String(projectId),
    budget,
    approvedSpent,
    pendingReserved,
    rejectedAmount,
    remainingBudget,
    availableBudgetAfterPending
  };
}

/**
 * Recalculates and persists project budget metrics atomically from Expense records.
 */
export async function recalculateProjectBudget(
  projectId,
  { ProjectModel = Project, ExpenseModel = Expense, session = null } = {}
) {
  const query = ProjectModel.findById(projectId);
  const project = session && query && typeof query.session === 'function' ? await query.session(session) : await query;
  if (!project) {
    return null;
  }

  const summary = await calculateProjectBudgetSummary(project, { ExpenseModel, session });

  if (typeof ProjectModel.findByIdAndUpdate === 'function') {
    await ProjectModel.findByIdAndUpdate(
      projectId,
      {
        $set: {
          approvedSpent: summary.approvedSpent,
          pendingReserved: summary.pendingReserved,
          rejectedAmount: summary.rejectedAmount,
          remainingBudget: summary.remainingBudget,
          availableBudgetAfterPending: summary.availableBudgetAfterPending
        }
      },
      session ? { session, new: true } : { new: true }
    );
  } else {
    project.approvedSpent = summary.approvedSpent;
    project.pendingReserved = summary.pendingReserved;
    project.rejectedAmount = summary.rejectedAmount;
    project.remainingBudget = summary.remainingBudget;
    project.availableBudgetAfterPending = summary.availableBudgetAfterPending;
    if (typeof project.save === 'function') {
      await project.save();
    }
  }

  return summary;
}
