import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { LogIn, UserCheck } from 'lucide-react';
import { formatAuthError, loginEmployee } from '../api/client.js';
import { getDashboardPathForRole, useAuth } from '../context/AuthContext.jsx';

export function EmployeeLoginPage() {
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
      const data = await loginEmployee({ email, password });
      setSession(data.token, data.user);
      navigate(getDashboardPathForRole(data.user.role), { replace: true });
    } catch (err) {
      setError(formatAuthError(err, 'Employee login failed'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="auth-wrapper">
      <div className="card auth-card">
        <div className="auth-header">
          <span className="pill pill-primary">
            <UserCheck size={14} /> Employee Portal
          </span>
          <h2>Employee Sign In</h2>
          <p className="muted-text">Sign in with your SpendFlow employee credentials to view your expenses.</p>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="employee-login-email">Work Email</label>
            <input
              id="employee-login-email"
              type="email"
              required
              autoComplete="email"
              placeholder="employee@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="employee-login-password">Password</label>
            <input
              id="employee-login-password"
              type="password"
              required
              autoComplete="current-password"
              placeholder="Enter your password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {error && <div className="alert alert-danger">{error}</div>}

          <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
            <LogIn size={16} />
            {submitting ? 'Signing in...' : 'Sign In as Employee'}
          </button>
        </form>

        <div className="auth-footer">
          <span>
            New employee? <Link to="/employee/register">Create an account</Link>
          </span>
          <span>
            Administrator? <Link to="/admin/login">Admin Sign In</Link>
          </span>
        </div>
      </div>
    </section>
  );
}
