import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { fetchCurrentUser, getStoredToken, setStoredToken } from '../api/client.js';

const AuthContext = createContext(null);

export function getDashboardPathForRole(role) {
  return role === 'admin' ? '/admin/dashboard' : '/employee/dashboard';
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(() => Boolean(getStoredToken()));

  const refreshUser = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setLoading(false);
      return null;
    }

    setLoading(true);
    try {
      const data = await fetchCurrentUser();
      setUser(data.user || null);
      return data.user || null;
    } catch (_err) {
      setStoredToken('');
      setUser(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const setSession = useCallback((token, authenticatedUser) => {
    setStoredToken(token);
    setUser(authenticatedUser);
  }, []);

  const logout = useCallback(() => {
    setStoredToken('');
    setUser(null);
  }, []);

  return (
    <AuthContext.Provider value={{ user, loading, setSession, logout, refreshUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
