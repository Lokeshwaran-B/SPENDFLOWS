import { useCallback, useEffect, useMemo, useState } from 'react';
import { Filter, FolderKanban, Receipt, User } from 'lucide-react';
import {
  fetchAssignedProjects,
  fetchEmployeeExpenses
} from '../api/client.js';
import { useAuth } from '../context/AuthContext.jsx';
import { VoiceExpenseSection } from '../components/VoiceExpenseSection.jsx';
import { formatCurrency, formatDate } from '../utils/format.js';

export function EmployeeDashboardPage() {
  const { user } = useAuth();
  const [projects, setProjects] = useState([]);
  const [expenses, setExpenses] = useState([]);
  const [summary, setSummary] = useState({
    pendingAmount: 0,
    rejectedAmount: 0
  });
  const [filters, setFilters] = useState({
    projectId: 'all',
    category: '',
    status: 'all',
    submissionSource: 'all',
    startDate: '',
    endDate: ''
  });

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadDashboard = useCallback(async (activeFilters = filters) => {
    setLoading(true);
    setError('');
    try {
      const [projRes, expRes] = await Promise.all([
        fetchAssignedProjects(),
        fetchEmployeeExpenses(activeFilters)
      ]);
      setProjects(projRes.projects || []);
      setExpenses(expRes.expenses || []);
      setSummary(
        expRes.summary || {
          pendingAmount: 0,
          rejectedAmount: 0
        }
      );
    } catch (err) {
      setError(err.message || 'Failed to load dashboard data');
    } finally {
      setLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    loadDashboard(filters);
  }, [loadDashboard, filters]);

  const categories = useMemo(() => {
    const set = new Set(expenses.map((e) => e.category).filter(Boolean));
    return Array.from(set);
  }, [expenses]);

  return (
    <>
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <User size={18} />
            Employee Dashboard — {user?.name}
          </h2>
          <div className="btn-row">
            <span className="pill pill-primary pill-department">{user?.department || 'General'}</span>
          </div>
        </div>

        <div className="status-grid status-grid-2">
          <div className="status-tile">
            <div className="status-label">Pending Approval</div>
            <div className="status-value text-warning">{formatCurrency(summary.pendingAmount)}</div>
          </div>
          <div className="status-tile">
            <div className="status-label">Rejected Amount</div>
            <div className="status-value text-danger">{formatCurrency(summary.rejectedAmount)}</div>
          </div>
        </div>
      </section>

      {projects.length > 0 && (
        <section className="card">
          <div className="card-header">
            <h2 className="card-title">
              <FolderKanban size={18} />
              Assigned Projects ({projects.length})
            </h2>
          </div>
          <div className="collection-list">
            {projects.map((p) => (
              <div key={p._id} className="collection-item">
                <h3>
                  {p.name} ({p.code})
                </h3>
                <p>
                  Budget: {formatCurrency(p.budget)} • Remaining: {formatCurrency(p.remainingBudget)}
                </p>
              </div>
            ))}
          </div>
        </section>
      )}

      <VoiceExpenseSection projects={projects} onConfirmed={() => loadDashboard(filters)} />

      <section className="card">
        <div className="card-header">
          <h2 className="card-title">
            <Receipt size={18} />
            My Expense Records ({expenses.length})
          </h2>
        </div>

        <div className="filter-bar">
          <div className="field">
            <label htmlFor="emp-filter-project">
              <Filter size={12} /> Project
            </label>
            <select
              id="emp-filter-project"
              value={filters.projectId}
              onChange={(e) => setFilters((f) => ({ ...f, projectId: e.target.value }))}
            >
              <option value="all">All Assigned Projects</option>
              {projects.map((p) => (
                <option key={p._id} value={p._id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          <div className="field">
            <label htmlFor="emp-filter-status">Status</label>
            <select
              id="emp-filter-status"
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
            <label htmlFor="emp-filter-source">Source</label>
            <select
              id="emp-filter-source"
              value={filters.submissionSource}
              onChange={(e) => setFilters((f) => ({ ...f, submissionSource: e.target.value }))}
            >
              <option value="all">All Sources</option>
              <option value="voice">Voice</option>
              <option value="manual">Manual</option>
            </select>
          </div>

          <div className="field">
            <label htmlFor="emp-filter-category">Category</label>
            <input
              id="emp-filter-category"
              type="text"
              list="emp-cat-list"
              placeholder="All categories"
              value={filters.category}
              onChange={(e) => setFilters((f) => ({ ...f, category: e.target.value }))}
            />
            <datalist id="emp-cat-list">
              {categories.map((cat) => (
                <option key={cat} value={cat} />
              ))}
            </datalist>
          </div>

          <div className="field">
            <label htmlFor="emp-filter-start">From Date</label>
            <input
              id="emp-filter-start"
              type="date"
              value={filters.startDate}
              onChange={(e) => setFilters((f) => ({ ...f, startDate: e.target.value }))}
            />
          </div>

          <div className="field">
            <label htmlFor="emp-filter-end">To Date</label>
            <input
              id="emp-filter-end"
              type="date"
              value={filters.endDate}
              onChange={(e) => setFilters((f) => ({ ...f, endDate: e.target.value }))}
            />
          </div>
        </div>

        {error && <div className="alert alert-danger">{error}</div>}

        {!loading && expenses.length === 0 ? (
          <p className="muted-text">No expense records match the selected filters.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Project</th>
                  <th>Category</th>
                  <th>Description</th>
                  <th>Amount</th>
                  <th>Payment Proof</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {expenses.map((expense) => (
                  <tr key={expense._id}>
                    <td>{formatDate(expense.expenseDate)}</td>
                    <td>{expense.projectId?.name || '—'}</td>
                    <td>{expense.category}</td>
                    <td>
                      <div>{expense.description || expense.name}</div>
                      {expense.status === 'rejected' && expense.rejectionReason && (
                        <div className="rejection-note">Reason: {expense.rejectionReason}</div>
                      )}
                    </td>
                    <td>
                      <strong>{formatCurrency(expense.amount, expense.currency)}</strong>
                    </td>
                    <td>
                      <div className="proof-history-status">
                        <span className="muted-text">
                          {expense.proofRemovedAt
                            ? 'Proof removed after approval'
                            : expense.proofFilename
                              ? expense.proofCleanupPending
                                ? 'Proof uploaded (cleanup pending)'
                                : 'Proof uploaded'
                              : 'Proof not uploaded'}
                        </span>
                      </div>
                    </td>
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
        )}
      </section>
    </>
  );
}
