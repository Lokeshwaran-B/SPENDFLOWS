import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { formatAuthError, loginAdmin } from '../api/client.js';
import { getDashboardPathForRole, useAuth } from '../context/AuthContext.jsx';

export function AdminLoginPage() {
  const navigate = useNavigate();
  const { user, setSession } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (user) {
    return <Navigate to={getDashboardPathForRole(user.role)} replace />;
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const data = await loginAdmin({ email, password });
      setSession(data.token, data.user);
      navigate('/admin/dashboard', { replace: true });
    } catch (err) {
      setError(formatAuthError(err, 'Admin login failed'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="auth-wrapper">
      <div className="card auth-card auth-card-admin">
        <div className="auth-header">
          <span className="pill pill-warning">
            <ShieldCheck size={14} /> Restricted Admin Access
          </span>
          <h2>Admin Sign In</h2>
          <p className="muted-text">
            Sign in with a provisioned administrator account to inspect company-wide employee and project expenses.
          </p>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="admin-login-email">Admin Email</label>
            <input
              id="admin-login-email"
              type="email"
              required
              autoComplete="email"
              placeholder="admin@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="admin-login-password">Password</label>
            <input
              id="admin-login-password"
              type="password"
              required
              autoComplete="current-password"
              placeholder="Enter admin password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {error && <div className="alert alert-danger">{error}</div>}

          <button type="submit" className="btn btn-admin btn-block" disabled={submitting}>
            <ShieldCheck size={16} />
            {submitting ? 'Authenticating...' : 'Sign In as Admin'}
          </button>
        </form>

        <div className="auth-footer">
          <span>
            Employee account? <Link to="/employee/login">Employee Sign In</Link>
          </span>
          <span>
            Need an employee account? <Link to="/employee/register">Register</Link>
          </span>
        </div>
      </div>
    </section>
  );
}
