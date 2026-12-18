import express from 'express';
import { Project } from '../models/Project.js';
import { Expense } from '../models/Expense.js';
import { calculateProjectBudgetSummary } from '../services/budgetService.js';

async function resolveProjectQuery(query) {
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
 * Creates project read routes for assigned employees and admins.
 */
export function createProjectRouter({
  ProjectModel = Project,
  ExpenseModel = Expense,
  requireAuth
}) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/', async (req, res, next) => {
    try {
      const filter =
        req.user.role === 'admin'
          ? {}
          : { assignedEmployees: req.user.id, status: 'active' };

      const projects = await resolveProjectQuery(ProjectModel.find(filter));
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

  return router;
}
