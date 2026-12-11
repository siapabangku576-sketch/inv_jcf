import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { AppSettings, PermissionAction, UserProfile } from '@shared/types.ts';
import { hasPermission } from '@shared/types.ts';
import { apiRequest, getStoredToken, setStoredToken } from '../lib/api.ts';
import { isSupabaseConfigured, signInWithSupabase, signOutSupabase } from '../lib/supabase.ts';

interface RegisterPayload {
  full_name: string;
  username?: string;
  email: string;
  password: string;
  role: 'supervisor' | 'admin' | 'outlet';
  outlet_id?: string | null;
  phone?: string;
}

interface AuthContextValue {
  user: UserProfile | null;
  settings: AppSettings | null;
  loading: boolean;
  postLoginLoading: boolean;
  finishPostLoginLoading: () => void;
  login: (identifier: string, password: string) => Promise<void>;
  register: (payload: RegisterPayload) => Promise<{ status: string; message: string }>;
  logout: () => Promise<void>;
  refreshMe: () => Promise<void>;
  can: (action: PermissionAction) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [postLoginLoading, setPostLoginLoading] = useState(false);

  const finishPostLoginLoading = useCallback(() => {
    setPostLoginLoading(false);
  }, []);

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
      setPostLoginLoading(false);
      setUser(null);
      setSettings(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const login = useCallback(async (identifier: string, password: string) => {
    if (isSupabaseConfigured()) {
      try {
        const sbSession = await signInWithSupabase(identifier, password);
        const res = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/supabase-session', {
          method: 'POST',
          body: { access_token: sbSession.accessToken },
        });
        setStoredToken(res.token);
        setPostLoginLoading(true);
        setUser(res.user);
        const me = await apiRequest<{ user: UserProfile; settings: AppSettings }>('/api/auth/me');
        setSettings(me.settings);
        return;
      } catch {
        // Fallback to backend session login (e.g., email confirmation pending or local dev account)
      }
    }

    const res = await apiRequest<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: { identifier, email: identifier, password },
    });
    setStoredToken(res.token);
    setPostLoginLoading(true);
    setUser(res.user);
    const me = await apiRequest<{ user: UserProfile; settings: AppSettings }>('/api/auth/me');
    setSettings(me.settings);
  }, []);

  const register = useCallback(async (payload: RegisterPayload) => {
    const res = await apiRequest<{ status: string; message: string }>(
      '/api/auth/register',
      {
        method: 'POST',
        body: payload,
      }
    );
    return { status: res.status, message: res.message };
  }, []);

  const logout = useCallback(async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
      await signOutSupabase();
    } catch {
      // ignore if token already expired
    } finally {
      setStoredToken(null);
      setPostLoginLoading(false);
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
    <AuthContext.Provider
      value={{
        user,
        settings,
        loading,
        postLoginLoading,
        finishPostLoginLoading,
        login,
        register,
        logout,
        refreshMe,
        can,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth harus digunakan di dalam AuthProvider');
  return ctx;
}
