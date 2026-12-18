import { Link, NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { LogOut, Wallet } from 'lucide-react';
import { getDashboardPathForRole, useAuth } from './context/AuthContext.jsx';
import { ProtectedRoute } from './components/ProtectedRoute.jsx';
import { EmployeeLoginPage } from './pages/EmployeeLoginPage.jsx';
import { EmployeeRegisterPage } from './pages/EmployeeRegisterPage.jsx';
import { AdminLoginPage } from './pages/AdminLoginPage.jsx';
import { EmployeeDashboardPage } from './pages/EmployeeDashboardPage.jsx';
import { AdminDashboardPage } from './pages/AdminDashboardPage.jsx';

export default function App() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  function handleLogout() {
    const target = user?.role === 'admin' ? '/admin/login' : '/employee/login';
    logout();
    navigate(target, { replace: true });
  }

  const homeTarget = user ? getDashboardPathForRole(user.role) : '/employee/login';

  return (
    <div className="app-shell">
      <header className="topbar">
        <Link to={homeTarget} className="brand brand-link">
          <div className="brand-icon">
            <Wallet size={20} />
          </div>
          <div>
            <h1>SpendFlow</h1>
            <p>Voice-Based Company Expense Tracker</p>
          </div>
        </Link>

        <nav className="topnav" aria-label="Primary navigation">
          {!user ? (
            <>
              <NavLink
                to="/employee/login"
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
              >
                Employee Login
              </NavLink>
              <NavLink
                to="/employee/register"
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
              >
                Register
              </NavLink>
              <NavLink
                to="/admin/login"
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
              >
                Admin Login
              </NavLink>
            </>
          ) : (
            <>
              <NavLink
                to={getDashboardPathForRole(user.role)}
                className={({ isActive }) => `nav-link${isActive ? ' active' : ''}`}
              >
                Dashboard
              </NavLink>
              <button type="button" className="btn" onClick={handleLogout}>
                <LogOut size={15} />
                Sign Out
              </button>
            </>
          )}
        </nav>
      </header>

      <main className="main-container">
        <Routes>
          <Route path="/" element={<Navigate to={homeTarget} replace />} />
          <Route path="/employee/login" element={<EmployeeLoginPage />} />
          <Route path="/login" element={<EmployeeLoginPage />} />
          <Route path="/employee/register" element={<EmployeeRegisterPage />} />
          <Route path="/register" element={<EmployeeRegisterPage />} />
          <Route path="/admin/login" element={<AdminLoginPage />} />
          <Route
            path="/employee/dashboard"
            element={
              <ProtectedRoute allowedRole="employee" loginPath="/employee/login">
                <EmployeeDashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/admin/dashboard"
            element={
              <ProtectedRoute allowedRole="admin" loginPath="/admin/login">
                <AdminDashboardPage />
              </ProtectedRoute>
            }
          />
          <Route path="*" element={<Navigate to={homeTarget} replace />} />
        </Routes>
      </main>
    </div>
  );
}
