import { Navigate } from 'react-router-dom';
import { getDashboardPathForRole, useAuth } from '../context/AuthContext.jsx';

export function ProtectedRoute({ allowedRole, loginPath, children }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <section className="card">
        <p className="muted-text">Verifying session...</p>
      </section>
    );
  }

  if (!user) {
    return <Navigate to={loginPath} replace />;
  }

  if (allowedRole && user.role !== allowedRole) {
    return <Navigate to={getDashboardPathForRole(user.role)} replace />;
  }

  return children;
}
