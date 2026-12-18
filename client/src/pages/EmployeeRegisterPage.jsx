import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { UserPlus } from 'lucide-react';
import { registerEmployee } from '../api/client.js';
import { getDashboardPathForRole, useAuth } from '../context/AuthContext.jsx';

export function EmployeeRegisterPage() {
  const navigate = useNavigate();
  const { user, setSession } = useAuth();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [department, setDepartment] = useState('');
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
      const data = await registerEmployee({ name, email, password, department });
      setSession(data.token, data.user);
      navigate('/employee/dashboard', { replace: true });
    } catch (err) {
      setError(err.message || 'Registration failed');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="auth-wrapper">
      <div className="card auth-card">
        <div className="auth-header">
          <span className="pill pill-primary">
            <UserPlus size={14} /> Employee Onboarding
          </span>
          <h2>Employee Registration</h2>
          <p className="muted-text">Create your SpendFlow employee account using your name, email, and password.</p>
        </div>

        <form className="auth-form" onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="register-name">Full Name</label>
            <input
              id="register-name"
              type="text"
              required
              minLength={2}
              autoComplete="name"
              placeholder="Aarav Sharma"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="register-email">Work Email</label>
            <input
              id="register-email"
              type="email"
              required
              autoComplete="email"
              placeholder="aarav@company.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="register-department">Department (optional)</label>
            <input
              id="register-department"
              type="text"
              placeholder="Operations"
              value={department}
              onChange={(e) => setDepartment(e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="register-password">Password</label>
            <input
              id="register-password"
              type="password"
              required
              minLength={8}
              autoComplete="new-password"
              placeholder="At least 8 characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>

          {error && <div className="alert alert-danger">{error}</div>}

          <button type="submit" className="btn btn-primary btn-block" disabled={submitting}>
            <UserPlus size={16} />
            {submitting ? 'Creating account...' : 'Register Employee Account'}
          </button>
        </form>

        <div className="auth-footer">
          <span>
            Already registered? <Link to="/employee/login">Employee Sign In</Link>
          </span>
          <span>
            Administrator? <Link to="/admin/login">Admin Sign In</Link>
          </span>
        </div>
      </div>
    </section>
  );
}
