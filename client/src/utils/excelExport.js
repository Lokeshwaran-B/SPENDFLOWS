import writeXlsxFile from 'write-excel-file/browser';
import { formatDate, formatDateTime, formatMonthYear } from './format.js';

function getDateStamp() {
  return new Date().toISOString().slice(0, 10);
}

function makeHeader(title) {
  return {
    value: title,
    fontWeight: 'bold',
    backgroundColor: '#f1f5f9'
  };
}

/**
 * Extracts unique display names for assigned employees on a project.
 * @param {Array<object>} assignedEmployees
 * @returns {string[]}
 */
export function getUniqueEmployeeNames(assignedEmployees) {
  if (!Array.isArray(assignedEmployees)) return [];

  const names = new Map();
  assignedEmployees.forEach((employee) => {
    const name =
      employee && typeof employee === 'object'
        ? String(employee.name || employee.email || '').trim()
        : '';
    const normalizedName = name.toLocaleLowerCase();
    if (name && !names.has(normalizedName)) {
      names.set(normalizedName, name);
    }
  });

  return [...names.values()];
}

function getProjectClientName(project) {
  return (
    project.clientName ||
    (typeof project.client === 'string' ? project.client : project.client?.name) ||
    project.code ||
    '—'
  );
}

function getProofExportStatus(expense) {
  if (expense.proofFilename) {
    return expense.proofOriginalName ? `Uploaded (${expense.proofOriginalName})` : 'Uploaded';
  }
  if (expense.proofRemovedAt) {
    return 'Removed after approval';
  }
  return 'Not uploaded';
}

/**
 * Exports Project Budgets & Employee Assignments rows to an .xlsx spreadsheet.
 * @param {Array<object>} projects
 */
export async function exportProjectBudgetsToExcel(projects) {
  const columns = [
    {
      header: makeHeader('Project Name'),
      type: String,
      width: 28,
      value: (p) => String(p.name || '—')
    },
    {
      header: makeHeader('Project Code'),
      type: String,
      width: 16,
      value: (p) => String(p.code || '—')
    },
    {
      header: makeHeader('Client'),
      type: String,
      width: 20,
      value: (p) => String(getProjectClientName(p))
    },
    {
      header: makeHeader('Total Budget'),
      type: Number,
      format: '#,##0.00',
      width: 16,
      value: (p) => Number(p.budget) || 0
    },
    {
      header: makeHeader('Approved Spent'),
      type: Number,
      format: '#,##0.00',
      width: 16,
      value: (p) => Number(p.approvedSpent) || 0
    },
    {
      header: makeHeader('Pending Reserved'),
      type: Number,
      format: '#,##0.00',
      width: 18,
      value: (p) => Number(p.pendingReserved) || 0
    },
    {
      header: makeHeader('Rejected'),
      type: Number,
      format: '#,##0.00',
      width: 14,
      value: (p) => Number(p.rejectedAmount) || 0
    },
    {
      header: makeHeader('Remaining Budget'),
      type: Number,
      format: '#,##0.00',
      width: 18,
      value: (p) => {
        const total = Number(p.budget) || 0;
        const spent = Number(p.approvedSpent) || 0;
        return Math.round((total - spent) * 100) / 100;
      }
    },
    {
      header: makeHeader('Budget Status'),
      type: String,
      width: 16,
      value: (p) => {
        const total = Number(p.budget) || 0;
        const spent = Number(p.approvedSpent) || 0;
        return total - spent < 0 ? 'Over Budget' : 'Within Budget';
      }
    },
    {
      header: makeHeader('Assigned Employees'),
      type: String,
      width: 32,
      value: (p) => {
        const names = getUniqueEmployeeNames(p.assignedEmployees);
        return names.length ? names.join(', ') : 'None';
      }
    },
    {
      header: makeHeader('Status'),
      type: String,
      width: 12,
      value: (p) => (p.status === 'active' ? 'Active' : 'Inactive')
    }
  ];

  await writeXlsxFile(
    projects,
    { sheet: 'Project Budgets', columns },
    { worker: false }
  ).toFile(`spendflow-project-budgets-${getDateStamp()}.xlsx`);
}

/**
 * Exports filtered expense records to an .xlsx spreadsheet.
 * @param {Array<object>} expenses
 */
export async function exportExpensesToExcel(expenses) {
  const columns = [
    {
      header: makeHeader('Employee'),
      type: String,
      width: 20,
      value: (e) => String(e.employeeId?.name || e.employeeId?.email || '—')
    },
    {
      header: makeHeader('Employee Email'),
      type: String,
      width: 26,
      value: (e) => String(e.employeeId?.email || '—')
    },
    {
      header: makeHeader('Project'),
      type: String,
      width: 24,
      value: (e) => String(e.projectId?.name || '—')
    },
    {
      header: makeHeader('Category'),
      type: String,
      width: 18,
      value: (e) => String(e.category || '—')
    },
    {
      header: makeHeader('Description'),
      type: String,
      width: 36,
      value: (e) => String(e.description || e.name || '—')
    },
    {
      header: makeHeader('Amount'),
      type: Number,
      format: '#,##0.00',
      width: 14,
      value: (e) => Number(e.amount) || 0
    },
    {
      header: makeHeader('Currency'),
      type: String,
      width: 10,
      value: (e) => String(e.currency || 'INR')
    },
    {
      header: makeHeader('Expense Date'),
      type: String,
      width: 16,
      value: (e) => String(formatDate(e.expenseDate))
    },
    {
      header: makeHeader('Month & Year'),
      type: String,
      width: 14,
      value: (e) => String(formatMonthYear(e.expenseDate || e.createdAt))
    },
    {
      header: makeHeader('Payment Method'),
      type: String,
      width: 16,
      value: (e) => String(e.paymentType || 'Other')
    },
    {
      header: makeHeader('Source'),
      type: String,
      width: 12,
      value: (e) => String(e.submissionSource || 'manual')
    },
    {
      header: makeHeader('Payment Proof'),
      type: String,
      width: 26,
      value: (e) => getProofExportStatus(e)
    },
    {
      header: makeHeader('Status'),
      type: String,
      width: 12,
      value: (e) => String(e.status || '—')
    },
    {
      header: makeHeader('Rejection Reason'),
      type: String,
      width: 28,
      value: (e) => String(e.rejectionReason || '')
    },
    {
      header: makeHeader('Submitted At'),
      type: String,
      width: 22,
      value: (e) => String(formatDateTime(e.createdAt))
    }
  ];

  await writeXlsxFile(
    expenses,
    { sheet: 'Expenses', columns },
    { worker: false }
  ).toFile(`spendflow-expenses-${getDateStamp()}.xlsx`);
}
