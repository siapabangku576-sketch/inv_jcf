import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AppSettings, PermissionAction, UserProfile } from '@shared/types.ts';
import { hasPermission } from '@shared/types.ts';
import { apiRequest, getStoredToken, setStoredToken } from '../lib/api.ts';

interface AuthContextValue {
  user: UserProfile | null;
  settings: AppSettings | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
  can: (action: PermissionAction) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshMe = useCallback(async () => {
    const token = getStoredToken();
    if (!token) {
      setUser(null);
      setSettings(null);
      setLoading(false);
      return;
    }
    try {
      const res = await apiRequest<{ user: UserProfile; settings: AppSettings }>('/api/auth/me');
      setUser(res.user);
      setSettings(res.settings);
    } catch {
      setStoredToken(null);
      setUser(null);
      setSettings(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    setStoredToken(res.token);
    setUser(res.user);
    const me = await apiRequest<{ user: UserProfile; settings: AppSettings }>('/api/auth/me');
    setSettings(me.settings);
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore if token already expired
    } finally {
      setStoredToken(null);
      setUser(null);
      setSettings(null);
    }
  }, []);

  const can = useCallback(
    (action: PermissionAction) => {
      if (!user) return false;
      return hasPermission(user.roles, action);
    },
    [user]
  );

  return (
    <AuthContext.Provider value={{ user, settings, loading, login, logout, refreshMe, can }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth harus digunakan di dalam AuthProvider');
  return ctx;
}
