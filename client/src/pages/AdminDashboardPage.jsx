import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AudioLines,
  Check,
  Eye,
  FileSpreadsheet,
  FolderKanban,
  History,
  Plus,
  Receipt,
  ShieldCheck,
  Users,
  X
} from 'lucide-react';
import {
  approveAdminExpense,
  assignEmployeesToProject,
  bulkReviewAdminExpenses,
  createAdminProject,
  fetchAdminAudioSessionDetail,
  fetchAdminDashboard,
  fetchAdminExpenses,
  fetchExpensePaymentProof,
  fetchExpenseDetail,
  rejectAdminExpense
} from '../api/client.js';
import {
  exportExpensesToExcel,
  exportProjectBudgetsToExcel,
  getUniqueEmployeeNames
} from '../utils/excelExport.js';
import { SortableTableHeader, TablePagination } from '../components/TableControls.jsx';
import { sortRows } from '../utils/table.js';
import {
  formatCurrency,
  formatDate,
  formatDateTime,
  formatMonthYear,
  getMonthYearKey
} from '../utils/format.js';

export function AdminDashboardPage() {
  const [dashboard, setDashboard] = useState(null);
  const [filteredExpenses, setFilteredExpenses] = useState([]);
  const [filters, setFilters] = useState({
    status: 'all',
    projectId: 'all',
    employeeId: 'all',
    month: 'all'
  });
  const [projectSort, setProjectSort] = useState({ key: '', direction: 'asc' });
  const [expenseSort, setExpenseSort] = useState({ key: '', direction: 'asc' });
  const [projectPage, setProjectPage] = useState(1);
  const [expensePage, setExpensePage] = useState(1);
  const [projectPageSize, setProjectPageSize] = useState(10);
  const [expensePageSize, setExpensePageSize] = useState(10);

  const [selectedIds, setSelectedIds] = useState([]);
  const [rejectTarget, setRejectTarget] = useState(null); // { mode: 'single'|'bulk', expenseId? }
  const [rejectionReason, setRejectionReason] = useState('');
  const [selectedAudioDetail, setSelectedAudioDetail] = useState(null);
  const [auditExpense, setAuditExpense] = useState(null);
  const [proofPreview, setProofPreview] = useState(null);

  const [newProject, setNewProject] = useState({ name: '', code: '', budget: '', description: '' });
  const [assignState, setAssignState] = useState({ projectId: '', employeeIds: [] });

  const [loading, setLoading] = useState(true);
  const [actionBusy, setActionBusy] = useState(false);
  const [exportTarget, setExportTarget] = useState('');
  const [proofDownloadingId, setProofDownloadingId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [projectError, setProjectError] = useState('');
  const [projectNotice, setProjectNotice] = useState('');
  const [assignError, setAssignError] = useState('');
  const [assignNotice, setAssignNotice] = useState('');

  useEffect(() => {
    return () => {
      if (proofPreview?.url) URL.revokeObjectURL(proofPreview.url);
    };
  }, [proofPreview]);

  const loadAll = useCallback(async (activeFilters = filters) => {
    setLoading(true);
    setError('');
    try {
      const [dashData, expData] = await Promise.all([
        fetchAdminDashboard(),
        fetchAdminExpenses(activeFilters)
      ]);
      setDashboard(dashData);
      setFilteredExpenses(expData.expenses || []);
    } catch (err) {
      setError(err.message || 'Failed to load admin dashboard');
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    loadAll(filters);
  }, [loadAll, filters]);

  useEffect(() => {
    setProjectPage(1);
    setExpensePage(1);
  }, [filters]);

  const summary = dashboard?.summary || {
    employeesCount: 0,
    projectsCount: 0,
    expensesCount: 0,
    pendingCount: 0,
    pendingAmount: 0
  };
  const projects = dashboard?.projects || [];
  const employees = dashboard?.employees || [];
  const allExpenses = dashboard?.expenses || [];

  const visibleProjects = useMemo(() => {
    const sorted = sortRows(projects, projectSort, (project, key) => {
      const client =
        project.clientName ||
        (typeof project.client === 'string' ? project.client : project.client?.name) ||
        project.code ||
        '—';
      const values = {
        name: project.name || '',
        client,
        budget: Number(project.budget) || 0,
        approvedSpent: Number(project.approvedSpent) || 0,
        pendingReserved: Number(project.pendingReserved) || 0,
        rejectedAmount: Number(project.rejectedAmount) || 0,
        remainingBudget: (Number(project.budget) || 0) - (Number(project.approvedSpent) || 0),
        employees: getUniqueEmployeeNames(project.assignedEmployees).join(', '),
        status: project.status || ''
      };
      return values[key];
    });
    return sorted.slice((projectPage - 1) * projectPageSize, projectPage * projectPageSize);
  }, [projects, projectSort, projectPage, projectPageSize]);

  const visibleExpenses = useMemo(() => {
    const sorted = sortRows(filteredExpenses, expenseSort, (expense, key) => {
      const date = expense.expenseDate || expense.createdAt;
      const values = {
        employee: expense.employeeId?.name || '',
        project: expense.projectId?.name || '',
        month: date ? new Date(date).getTime() : null,
        category: expense.category || '',
        description: expense.description || expense.name || '',
        amount: Number(expense.amount) || 0,
        status: expense.status || ''
      };
      return values[key];
    });
    return sorted.slice((expensePage - 1) * expensePageSize, expensePage * expensePageSize);
  }, [filteredExpenses, expenseSort, expensePage, expensePageSize]);

  useEffect(() => {
    setProjectPage((current) =>
      Math.min(current, Math.max(1, Math.ceil(projects.length / projectPageSize)))
    );
    setExpensePage((current) =>
      Math.min(current, Math.max(1, Math.ceil(filteredExpenses.length / expensePageSize)))
    );
  }, [projects.length, filteredExpenses.length, projectPageSize, expensePageSize]);

  const pendingExpenses = useMemo(
    () => allExpenses.filter((e) => e.status === 'pending'),
    [allExpenses]
  );

  const monthYearOptions = useMemo(() => {
    const map = new Map();
    allExpenses.forEach((expense) => {
      const dateValue = expense.expenseDate || expense.createdAt;
      const key = getMonthYearKey(dateValue);
      if (key && !map.has(key)) {
        map.set(key, formatMonthYear(dateValue));
      }
    });
    return [...map.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([value, label]) => ({ value, label }));
  }, [allExpenses]);

  function handleSort(setSort, setPage, key) {
    setSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc'
    }));
    setPage(1);
  }

  function toggleSelectExpense(id) {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function toggleSelectAllPending() {
    if (selectedIds.length === pendingExpenses.length) {
      setSelectedIds([]);
    } else {
      setSelectedIds(pendingExpenses.map((e) => e._id));
    }
  }

  async function handleApproveSingle(expenseId) {
    setActionBusy(true);
    setError('');
    setNotice('');
    try {
      await approveAdminExpense(expenseId, 'Approved by admin');
      setSelectedIds((prev) => prev.filter((id) => id !== expenseId));
      setNotice('Expense approved and project budget updated.');
      await loadAll(filters);
      if (selectedAudioDetail?.session?._id) {
        const refreshed = await fetchAdminAudioSessionDetail(selectedAudioDetail.session._id);
        setSelectedAudioDetail(refreshed);
      }
    } catch (err) {
      setError(err.message || 'Approval failed');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleBulkApprove(ids = selectedIds) {
    if (!ids.length) return;
    setActionBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await bulkReviewAdminExpenses({
        expenseIds: ids,
        decision: 'approve',
        note: 'Bulk approved by admin'
      });
      setSelectedIds([]);
      setNotice(`Approved ${res.updatedCount} expense(s) and updated project budgets.`);
      await loadAll(filters);
      if (selectedAudioDetail?.session?._id) {
        const refreshed = await fetchAdminAudioSessionDetail(selectedAudioDetail.session._id);
        setSelectedAudioDetail(refreshed);
      }
    } catch (err) {
      setError(err.message || 'Bulk approval failed');
    } finally {
      setActionBusy(false);
    }
  }

  async function handleSubmitRejection(event) {
    event.preventDefault();
    if (!rejectionReason.trim()) {
      setError('Please enter a rejection reason.');
      return;
    }

    setActionBusy(true);
    setError('');
    setNotice('');
    try {
      if (rejectTarget?.mode === 'single') {
        await rejectAdminExpense(rejectTarget.expenseId, rejectionReason.trim());
        setSelectedIds((prev) => prev.filter((id) => id !== rejectTarget.expenseId));
        setNotice('Expense rejected with audit reason recorded.');
      } else if (rejectTarget?.mode === 'bulk') {
        const res = await bulkReviewAdminExpenses({
          expenseIds: rejectTarget.expenseIds,
          decision: 'reject',
          rejectionReason: rejectionReason.trim()
        });
        setSelectedIds([]);
        setNotice(`Rejected ${res.updatedCount} expense(s) with audit reasons recorded.`);
      }
      setRejectTarget(null);
      setRejectionReason('');
      await loadAll(filters);
      if (selectedAudioDetail?.session?._id) {
        const refreshed = await fetchAdminAudioSessionDetail(selectedAudioDetail.session._id);
        setSelectedAudioDetail(refreshed);
      }
    } catch (err) {
      setError(err.message || 'Rejection failed');
    } finally {
      setActionBusy(false);
    }
  }

  async function openAudioSession(sessionId) {
    setError('');
    try {
      const data = await fetchAdminAudioSessionDetail(sessionId);
      setSelectedAudioDetail(data);
    } catch (err) {
      setError(err.message || 'Could not load audio session details');
    }
  }

  async function openAuditHistory(expenseId) {
    setError('');
    try {
      const data = await fetchExpenseDetail(expenseId);
      setAuditExpense(data.expense);
    } catch (err) {
      setError(err.message || 'Could not load audit history');
    }
  }

  async function openPaymentProof(expense) {
    setError('');
    setProofDownloadingId(expense._id);
    try {
      const proof = await fetchExpensePaymentProof(expense._id);
      const url = URL.createObjectURL(proof.blob);
      const filename = proof.filename || expense.proofOriginalName || 'payment-proof';
      const mimeType = proof.mimeType || expense.proofMimeType || '';
      const isImage =
        mimeType.startsWith('image/') ||
        /\.(png|jpe?g|webp|gif|bmp)$/i.test(filename);
      setProofPreview({
        expenseId: expense._id,
        url,
        filename,
        mimeType,
        isImage,
        description: expense.description || expense.name || 'Payment proof'
      });
    } catch (err) {
      setError(err.message || 'Could not open payment proof');
    } finally {
      setProofDownloadingId('');
    }
  }

  async function handleExportProjectsExcel() {
    if (!projects.length) return;
    setError('');
    setExportTarget('projects');
    try {
      await exportProjectBudgetsToExcel(projects);
      setNotice('Exported project budgets & employee assignments to Excel.');
    } catch (err) {
      setError(err.message || 'Failed to export project budgets');
    } finally {
      setExportTarget('');
    }
  }

  async function handleExportExpensesExcel() {
    if (!filteredExpenses.length) return;
    setError('');
    setExportTarget('expenses');
    try {
      await exportExpensesToExcel(filteredExpenses);
      setNotice('Exported filtered expense records to Excel.');
    } catch (err) {
      setError(err.message || 'Failed to export expense records');
    } finally {
      setExportTarget('');
    }
  }

  function renderProofCell(expense, { showRemovedNote = false } = {}) {
    if (expense.proofFilename) {
      return (
        <div className="proof-admin-actions">
          <button
            type="button"
            className="btn btn-small"
            title="View uploaded payment proof"
            aria-label="View uploaded payment proof"
            disabled={proofDownloadingId === expense._id}
            onClick={() => openPaymentProof(expense)}
          >
            <Eye size={14} />
            {proofDownloadingId === expense._id ? 'Loading...' : 'View'}
          </button>
        </div>
      );
    }

    if (showRemovedNote && expense.proofRemovedAt) {
      return <span className="muted-text">Proof removed after approval</span>;
    }

    return <span className="muted-text">Proof not uploaded</span>;
  }

  async function handleCreateProject(event) {
    event.preventDefault();
    setProjectError('');
    setProjectNotice('');
    setActionBusy(true);
    try {
      await createAdminProject({
        name: newProject.name,
        code: newProject.code,
        budget: Number(newProject.budget),
        description: newProject.description
      });
      setNewProject({ name: '', code: '', budget: '', description: '' });
      setProjectNotice('Project created.');
      await loadAll(filters);
    } catch (err) {
      setProjectError(err.message || 'Failed to create project');
    } finally {
      setActionBusy(false);
    }
  }

  function handleSelectProjectForAssign(projectId) {
    setAssignError('');
    setAssignNotice('');
    const project = projects.find((p) => String(p._id) === String(projectId));
    const currentEmpIds = (project?.assignedEmployees || []).map((e) => String(e._id || e));
    setAssignState({ projectId, employeeIds: currentEmpIds });
  }

  function toggleAssignEmployee(empId) {
    setAssignError('');
    setAssignNotice('');
    setAssignState((prev) => ({
      ...prev,
      employeeIds: prev.employeeIds.includes(empId)
        ? prev.employeeIds.filter((id) => id !== empId)
        : [...prev.employeeIds, empId]
    }));
  }

  async function handleSaveAssignments(event) {
    event.preventDefault();
    if (!assignState.projectId) return;
    setActionBusy(true);
    setAssignError('');
    setAssignNotice('');
    try {
      await assignEmployeesToProject(assignState.projectId, assignState.employeeIds);
      setAssignState({ projectId: '', employeeIds: [] });
      setAssignNotice('Project employee assignments updated.');
      await loadAll(filters);
    } catch (err) {
      setAssignError(err.message || 'Failed to update assignments');
    } finally {
      setActionBusy(false);
    }
  }

  return (
    <>
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <ShieldCheck size={18} />
            Admin Approval &amp; Budget Dashboard
          </h2>
        </div>

        {error && <div className="alert alert-danger">{error}</div>}
        {notice && <div className="alert alert-success">{notice}</div>}

        <div className="status-grid">
          <div className="status-tile">
            <div className="status-label">Pending Approvals</div>
            <div className="status-value text-warning">
              {summary.pendingCount} ({formatCurrency(summary.pendingAmount)})
            </div>
          </div>
          <div className="status-tile">
            <div className="status-label">Employees</div>
            <div className="status-value">
              <Users size={16} />
              {summary.employeesCount}
            </div>
          </div>
          <div className="status-tile">
            <div className="status-label">Projects</div>
            <div className="status-value">
              <FolderKanban size={16} />
              {summary.projectsCount}
            </div>
          </div>
          <div className="status-tile">
            <div className="status-label">Total Expense Records</div>
            <div className="status-value">
              <Receipt size={16} />
              {summary.expensesCount}
            </div>
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Receipt size={18} />
            Pending Expense Approvals ({pendingExpenses.length})
          </h2>
          {pendingExpenses.length > 0 && (
            <div className="btn-row">
              <button type="button" className="btn" onClick={toggleSelectAllPending}>
                {selectedIds.length === pendingExpenses.length ? 'Clear Selection' : 'Select All Pending'}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={selectedIds.length === 0 || actionBusy}
                onClick={() => handleBulkApprove(selectedIds)}
              >
                <Check size={15} />
                Approve Selected ({selectedIds.length})
              </button>
              <button
                type="button"
                className="btn btn-danger"
                disabled={selectedIds.length === 0 || actionBusy}
                onClick={() => {
                  setRejectTarget({ mode: 'bulk', expenseIds: selectedIds });
                  setRejectionReason('');
                }}
              >
                <X size={15} />
                Reject Selected ({selectedIds.length})
              </button>
            </div>
          )}
        </div>

        {pendingExpenses.length === 0 ? (
          <p className="muted-text">No pending expenses awaiting approval.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Select</th>
                  <th>Employee</th>
                  <th>Project</th>
                  <th>Category / Description</th>
                  <th>Amount</th>
                  <th>Expense Date</th>
                  <th>Payment Method</th>
                  <th>Payment Proof</th>
                  <th>Submitted</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {pendingExpenses.map((expense) => (
                  <tr key={expense._id}>
                    <td>
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(expense._id)}
                        onChange={() => toggleSelectExpense(expense._id)}
                      />
                    </td>
                    <td>{expense.employeeId?.name || expense.employeeId?.email || '—'}</td>
                    <td>{expense.projectId?.name || '—'}</td>
                    <td>
                      <span className="pill pill-primary">{expense.category}</span>
                      <div>{expense.description || expense.name}</div>
                    </td>
                    <td>
                      <strong>{formatCurrency(expense.amount, expense.currency)}</strong>
                    </td>
                    <td>{formatDate(expense.expenseDate)}</td>
                    <td>{expense.paymentType || 'Other'}</td>
                    <td>{renderProofCell(expense)}</td>
                    <td>{formatDateTime(expense.createdAt)}</td>
                    <td>
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={actionBusy}
                          onClick={() => handleApproveSingle(expense._id)}
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger"
                          disabled={actionBusy}
                          onClick={() => {
                            setRejectTarget({ mode: 'single', expenseId: expense._id });
                            setRejectionReason('');
                          }}
                        >
                          Reject
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {rejectTarget && (
          <form className="rejection-modal-box" onSubmit={handleSubmitRejection}>
            <h3>
              {rejectTarget.mode === 'bulk'
                ? `Reject ${rejectTarget.expenseIds.length} Selected Expense(s)`
                : 'Reject Expense'}
            </h3>
            <div className="field">
              <label htmlFor="admin-rejection-reason">Mandatory Rejection Reason</label>
              <input
                id="admin-rejection-reason"
                type="text"
                required
                placeholder="e.g., Personal lunch is outside project travel policy"
                value={rejectionReason}
                onChange={(e) => setRejectionReason(e.target.value)}
              />
            </div>
            <div className="btn-row">
              <button type="submit" className="btn btn-danger" disabled={actionBusy}>
                Confirm Rejection
              </button>
              <button type="button" className="btn" onClick={() => setRejectTarget(null)}>
                Cancel
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="card">
        <div className="admin-forms-grid">
          <form className="subpanel-form" onSubmit={handleCreateProject}>
            <h3>
              <Plus size={15} /> Create Project
            </h3>
            <div className="field">
              <label htmlFor="proj-name">Project Name</label>
              <input
                id="proj-name"
                type="text"
                required
                placeholder="Client A Website Development"
                value={newProject.name}
                onChange={(e) => {
                  setProjectError('');
                  setProjectNotice('');
                  setNewProject((p) => ({ ...p, name: e.target.value }));
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="proj-code">Project Code</label>
              <input
                id="proj-code"
                type="text"
                required
                placeholder="CLIENT-A"
                value={newProject.code}
                onChange={(e) => {
                  setProjectError('');
                  setProjectNotice('');
                  setNewProject((p) => ({ ...p, code: e.target.value }));
                }}
              />
            </div>
            <div className="field">
              <label htmlFor="proj-budget">Budget (INR)</label>
              <input
                id="proj-budget"
                type="number"
                min="0"
                required
                placeholder="100000"
                value={newProject.budget}
                onChange={(e) => {
                  setProjectError('');
                  setProjectNotice('');
                  setNewProject((p) => ({ ...p, budget: e.target.value }));
                }}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={actionBusy}>
              Create Project
            </button>
            {projectError && <div className="alert alert-danger">{projectError}</div>}
            {projectNotice && <div className="alert alert-success">{projectNotice}</div>}
          </form>

          <form className="subpanel-form" onSubmit={handleSaveAssignments}>
            <h3>
              <Users size={15} /> Assign Employees to Project
            </h3>
            <div className="field">
              <label htmlFor="assign-project-select">Project</label>
              <select
                id="assign-project-select"
                value={assignState.projectId}
                onChange={(e) => handleSelectProjectForAssign(e.target.value)}
              >
                <option value="">Select a project...</option>
                {projects.map((p) => (
                  <option key={p._id} value={p._id}>
                    {p.name} ({p.code})
                  </option>
                ))}
              </select>
            </div>
            {assignState.projectId && (
              <div className="checkbox-list">
                {employees.length === 0 ? (
                  <p className="muted-text small-text">No registered employees yet.</p>
                ) : (
                  employees.map((emp) => (
                    <label key={emp._id || emp.id} className="checkbox-item">
                      <input
                        type="checkbox"
                        checked={assignState.employeeIds.includes(String(emp._id || emp.id))}
                        onChange={() => toggleAssignEmployee(String(emp._id || emp.id))}
                      />
                      <span>
                        {emp.name} ({emp.email})
                      </span>
                    </label>
                  ))
                )}
              </div>
            )}
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!assignState.projectId || actionBusy}
            >
              Save Assignments
            </button>
            {assignError && <div className="alert alert-danger">{assignError}</div>}
            {assignNotice && <div className="alert alert-success">{assignNotice}</div>}
          </form>
        </div>
      </section>

      {selectedAudioDetail && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <AudioLines size={18} />
              Audio Submission {selectedAudioDetail.session?.sessionCode}
            </h2>
            <div className="btn-row">
              {(selectedAudioDetail.expenses || []).some((e) => e.status === 'pending') && (
                <>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={actionBusy}
                    onClick={() =>
                      handleBulkApprove(
                        selectedAudioDetail.expenses
                          .filter((e) => e.status === 'pending')
                          .map((e) => e._id)
                      )
                    }
                  >
                    Approve All Pending in Session
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={actionBusy}
                    onClick={() => {
                      setRejectTarget({
                        mode: 'bulk',
                        expenseIds: selectedAudioDetail.expenses
                          .filter((e) => e.status === 'pending')
                          .map((e) => e._id)
                      });
                      setRejectionReason('');
                    }}
                  >
                    Reject All Pending in Session
                  </button>
                </>
              )}
              <button type="button" className="btn" onClick={() => setSelectedAudioDetail(null)}>
                Close
              </button>
            </div>
          </div>

          <p className="muted-text">
            <strong>Employee:</strong> {selectedAudioDetail.session?.employeeId?.name} (
            {selectedAudioDetail.session?.employeeId?.email}) • <strong>Project:</strong>{' '}
            {selectedAudioDetail.session?.projectId?.name} • <strong>Audio Cleanup:</strong>{' '}
            {selectedAudioDetail.session?.audioDeleted ? 'Deleted after confirmation' : 'Retained'}
          </p>
          <div className="transcript-box">
            <span className="status-label">Transcript</span>
            <p>{selectedAudioDetail.session?.transcript || '—'}</p>
          </div>

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Category</th>
                  <th>Description</th>
                  <th>Amount</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {(selectedAudioDetail.expenses || []).map((exp) => (
                  <tr key={exp._id}>
                    <td>{exp.category}</td>
                    <td>
                      {exp.description}
                      {exp.rejectionReason && (
                        <div className="rejection-note">Reason: {exp.rejectionReason}</div>
                      )}
                    </td>
                    <td>{formatCurrency(exp.amount, exp.currency)}</td>
                    <td>
                      <span
                        className={`pill ${
                          exp.status === 'approved'
                            ? 'pill-success'
                            : exp.status === 'rejected'
                              ? 'pill-danger'
                              : 'pill-warning'
                        }`}
                      >
                        {exp.status}
                      </span>
                    </td>
                    <td>
                      {exp.status === 'pending' ? (
                        <div className="btn-row">
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={actionBusy}
                            onClick={() => handleApproveSingle(exp._id)}
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="btn btn-danger"
                            disabled={actionBusy}
                            onClick={() => {
                              setRejectTarget({ mode: 'single', expenseId: exp._id });
                              setRejectionReason('');
                            }}
                          >
                            Reject
                          </button>
                        </div>
                      ) : (
                        <button type="button" className="btn" onClick={() => openAuditHistory(exp._id)}>
                          <History size={14} /> Audit
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <FolderKanban size={18} />
            Project Budgets &amp; Employee Assignments ({projects.length})
          </h2>
          <button
            type="button"
            className="btn"
            onClick={handleExportProjectsExcel}
            disabled={projects.length === 0 || exportTarget === 'projects'}
          >
            <FileSpreadsheet size={15} />
            {exportTarget === 'projects' ? 'Exporting...' : 'Export Excel'}
          </button>
        </div>

        <div className="project-budget-table-wrap">
          <table className="project-budget-table">
            <thead>
              <tr>
                <th scope="col">S. No.</th>
                <SortableTableHeader
                  label="Project Name"
                  sortKey="name"
                  sort={projectSort}
                  onSort={(key) => handleSort(setProjectSort, setProjectPage, key)}
                />
                <SortableTableHeader
                  label="Client"
                  sortKey="client"
                  sort={projectSort}
                  onSort={(key) => handleSort(setProjectSort, setProjectPage, key)}
                />
                <SortableTableHeader
                  label="Total Budget"
                  sortKey="budget"
                  sort={projectSort}
                  onSort={(key) => handleSort(setProjectSort, setProjectPage, key)}
                  className="financial-cell"
                />
                <SortableTableHeader
                  label="Approved Spent"
                  sortKey="approvedSpent"
                  sort={projectSort}
                  onSort={(key) => handleSort(setProjectSort, setProjectPage, key)}
                  className="financial-cell"
                />
                <SortableTableHeader
                  label="Pending Reserved"
                  sortKey="pendingReserved"
                  sort={projectSort}
                  onSort={(key) => handleSort(setProjectSort, setProjectPage, key)}
                  className="financial-cell"
                />
                <SortableTableHeader
                  label="Rejected"
                  sortKey="rejectedAmount"
                  sort={projectSort}
                  onSort={(key) => handleSort(setProjectSort, setProjectPage, key)}
                  className="financial-cell"
                />
                <SortableTableHeader
                  label="Remaining Budget"
                  sortKey="remainingBudget"
                  sort={projectSort}
                  onSort={(key) => handleSort(setProjectSort, setProjectPage, key)}
                  className="financial-cell"
                />
                <SortableTableHeader
                  label="Assigned Employees"
                  sortKey="employees"
                  sort={projectSort}
                  onSort={(key) => handleSort(setProjectSort, setProjectPage, key)}
                />
                <SortableTableHeader
                  label="Status"
                  sortKey="status"
                  sort={projectSort}
                  onSort={(key) => handleSort(setProjectSort, setProjectPage, key)}
                />
              </tr>
            </thead>
            <tbody>
              {projects.length === 0 ? (
                <tr>
                  <td colSpan={10} className="project-budget-empty">No projects yet.</td>
                </tr>
              ) : (
                visibleProjects.map((project, index) => {
                  const totalBudget = Number(project.budget) || 0;
                  const approvedSpent = Number(project.approvedSpent) || 0;
                  const pendingReserved = Number(project.pendingReserved) || 0;
                  const rejectedAmount = Number(project.rejectedAmount) || 0;
                  const remainingBudget = Math.round((totalBudget - approvedSpent) * 100) / 100;
                  const assignedEmployeeNames = getUniqueEmployeeNames(project.assignedEmployees);
                  const isActive = project.status === 'active';
                  const client =
                    project.clientName ||
                    (typeof project.client === 'string' ? project.client : project.client?.name) ||
                    project.code ||
                    '—';

                  return (
                    <tr key={project._id}>
                      <td>{(projectPage - 1) * projectPageSize + index + 1}</td>
                      <td className="project-name-cell">
                        <strong>{project.name}</strong>
                        <span>{project.code}</span>
                      </td>
                      <td>{client}</td>
                      <td className="financial-cell">{formatCurrency(totalBudget)}</td>
                      <td className="financial-cell">{formatCurrency(approvedSpent)}</td>
                      <td className="financial-cell pending-budget-cell">
                        {formatCurrency(pendingReserved)}
                      </td>
                      <td className="financial-cell">{formatCurrency(rejectedAmount)}</td>
                      <td className="financial-cell">
                        <strong className={
                          remainingBudget > 0
                            ? 'remaining-positive'
                            : remainingBudget < 0
                              ? 'remaining-negative'
                              : ''
                        }>
                          {formatCurrency(remainingBudget)}
                        </strong>
                        {remainingBudget < 0 && (
                          <span className="over-budget-badge">OVER BUDGET</span>
                        )}
                      </td>
                      <td>
                        {assignedEmployeeNames.length
                          ? assignedEmployeeNames.join(', ')
                          : 'None'}
                      </td>
                      <td>
                        <span className={`project-status-badge ${isActive ? 'is-active' : 'is-inactive'}`}>
                          {isActive ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        {projects.length > 0 && (
          <TablePagination
            page={projectPage}
            setPage={setProjectPage}
            pageSize={projectPageSize}
            setPageSize={setProjectPageSize}
            totalItems={projects.length}
          />
        )}
      </section>

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <History size={18} />
            All Expenses &amp; Approval History ({filteredExpenses.length})
          </h2>
          <button
            type="button"
            className="btn"
            onClick={handleExportExpensesExcel}
            disabled={filteredExpenses.length === 0 || exportTarget === 'expenses'}
          >
            <FileSpreadsheet size={15} />
            {exportTarget === 'expenses' ? 'Exporting...' : 'Export Excel'}
          </button>
        </div>

        <div className="filter-bar">
          <div className="field">
            <label htmlFor="adm-filter-status">Status</label>
            <select
              id="adm-filter-status"
              value={filters.status}
              onChange={(e) => setFilters((f) => ({ ...f, status: e.target.value }))}
            >
              <option value="all">All Statuses</option>
              <option value="pending">Pending</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="adm-filter-project">Project</label>
            <select
              id="adm-filter-project"
              value={filters.projectId}
              onChange={(e) => setFilters((f) => ({ ...f, projectId: e.target.value }))}
            >
              <option value="all">All Projects</option>
              {projects.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="adm-filter-employee">Employee</label>
            <select
              id="adm-filter-employee"
              value={filters.employeeId}
              onChange={(e) => setFilters((f) => ({ ...f, employeeId: e.target.value }))}
            >
              <option value="all">All Employees</option>
              {employees.map((emp) => (
                <option key={emp._id || emp.id} value={emp._id || emp.id}>
                  {emp.name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="adm-filter-month">Month &amp; Year</label>
            <select
              id="adm-filter-month"
              value={filters.month}
              onChange={(e) => setFilters((f) => ({ ...f, month: e.target.value }))}
            >
              <option value="all">All Months</option>
              {monthYearOptions.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">S. No.</th>
                <SortableTableHeader
                  label="Employee"
                  sortKey="employee"
                  sort={expenseSort}
                  onSort={(key) => handleSort(setExpenseSort, setExpensePage, key)}
                />
                <SortableTableHeader
                  label="Project"
                  sortKey="project"
                  sort={expenseSort}
                  onSort={(key) => handleSort(setExpenseSort, setExpensePage, key)}
                />
                <SortableTableHeader
                  label="Month & Year"
                  sortKey="month"
                  sort={expenseSort}
                  onSort={(key) => handleSort(setExpenseSort, setExpensePage, key)}
                />
                <SortableTableHeader
                  label="Category"
                  sortKey="category"
                  sort={expenseSort}
                  onSort={(key) => handleSort(setExpenseSort, setExpensePage, key)}
                />
                <SortableTableHeader
                  label="Description"
                  sortKey="description"
                  sort={expenseSort}
                  onSort={(key) => handleSort(setExpenseSort, setExpensePage, key)}
                />
                <SortableTableHeader
                  label="Amount"
                  sortKey="amount"
                  sort={expenseSort}
                  onSort={(key) => handleSort(setExpenseSort, setExpensePage, key)}
                />
                <SortableTableHeader
                  label="Status"
                  sortKey="status"
                  sort={expenseSort}
                  onSort={(key) => handleSort(setExpenseSort, setExpensePage, key)}
                />
              </tr>
            </thead>
            <tbody>
              {visibleExpenses.map((expense, index) => (
                <tr key={expense._id}>
                  <td>{(expensePage - 1) * expensePageSize + index + 1}</td>
                  <td>{expense.employeeId?.name || '—'}</td>
                  <td>{expense.projectId?.name || '—'}</td>
                  <td>{formatMonthYear(expense.expenseDate || expense.createdAt)}</td>
                  <td>{expense.category}</td>
                  <td>
                    <div>{expense.description || expense.name}</div>
                    {expense.rejectionReason && (
                      <div className="rejection-note">Reason: {expense.rejectionReason}</div>
                    )}
                  </td>
                  <td>{formatCurrency(expense.amount, expense.currency)}</td>
                  <td>
                    <span
                      className={`pill ${
                        expense.status === 'approved'
                          ? 'pill-success'
                          : expense.status === 'rejected'
                            ? 'pill-danger'
                            : 'pill-warning'
                      }`}
                    >
                      {expense.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filteredExpenses.length > 0 && (
          <TablePagination
            page={expensePage}
            setPage={setExpensePage}
            pageSize={expensePageSize}
            setPageSize={setExpensePageSize}
            totalItems={filteredExpenses.length}
          />
        )}

        {auditExpense && (
          <div className="session-detail-box">
            <div className="card-header">
              <h3>
                Audit History — {auditExpense.category}: {auditExpense.description}
              </h3>
              <button type="button" className="btn" onClick={() => setAuditExpense(null)}>
                Close
              </button>
            </div>
            <ul className="audit-list">
              {(auditExpense.auditHistory || []).map((entry, idx) => (
                <li key={idx}>
                  <strong>{entry.action.toUpperCase()}</strong> by{' '}
                  {entry.actorId?.name || entry.actorRole} ({formatDateTime(entry.timestamp)})
                  {entry.note ? ` — ${entry.note}` : ''}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {proofPreview && (
        <div
          className="proof-preview-overlay"
          role="presentation"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setProofPreview(null);
            }
          }}
        >
          <section className="proof-preview-modal" role="dialog" aria-modal="true" aria-label="Payment proof">
            <header className="proof-preview-header">
              <div>
                <h3>{proofPreview.description}</h3>
                <span className="muted-text">{proofPreview.filename}</span>
              </div>
              <div className="btn-row">
                {proofPreview.mimeType === 'application/pdf' && (
                  <a
                    className="btn btn-small"
                    href={proofPreview.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Open PDF
                  </a>
                )}
                <button type="button" className="btn" onClick={() => setProofPreview(null)}>
                  <X size={15} /> Close
                </button>
              </div>
            </header>
            {proofPreview.isImage ? (
              <img className="proof-preview-large" src={proofPreview.url} alt="Uploaded payment proof" />
            ) : (
              <iframe
                className="proof-preview-pdf"
                title="Payment proof PDF preview"
                src={proofPreview.url}
              />
            )}
          </section>
        </div>
      )}
    </>
  );
}
