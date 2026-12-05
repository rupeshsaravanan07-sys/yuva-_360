import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

export interface CustomerUser {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
}

export interface RequestOtpResult {
  message: string;
  isExistingUser: boolean;
  expiresInSeconds: number;
  deliveryChannel: 'SMS' | 'WHATSAPP' | 'DEV_PREVIEW';
  devOtp?: string;
}

interface AuthContextValue {
  user: CustomerUser | null;
  loading: boolean;
  refreshUser: () => Promise<void>;
  requestOtp: (phone: string) => Promise<RequestOtpResult>;
  verifyOtp: (input: {
    phone: string;
    otp: string;
    fullName?: string;
  }) => Promise<{ isNewUser: boolean }>;
  login: (email: string, password: string) => Promise<void>;
  register: (input: {
    fullName: string;
    email: string;
    phone?: string;
    password: string;
  }) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<CustomerUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshUser = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        setUser(data.user ?? null);
      } else {
        setUser(null);
      }
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const mergeGuestCartIfAny = async () => {
    try {
      const raw = localStorage.getItem('apex_arena_cart_v1');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        await fetch('/api/cart/merge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ items: parsed }),
        });
      }
    } catch {
      // Ignore merge error if guest cart empty
    }
  };

  const requestOtp = async (phone: string): Promise<RequestOtpResult> => {
    const res = await fetch('/api/auth/otp/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ phone }),
    });
    const data = await res.json();
    if (!res.ok) {
      const msg = data.details?.[0]?.message || data.error || 'Unable to send OTP.';
      throw new Error(msg);
    }
    return data as RequestOtpResult;
  };

  const verifyOtp = async (input: {
    phone: string;
    otp: string;
    fullName?: string;
  }): Promise<{ isNewUser: boolean }> => {
    const res = await fetch('/api/auth/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(input),
    });
    const data = await res.json();
    if (!res.ok) {
      const msg = data.details?.[0]?.message || data.error || 'OTP verification failed.';
      throw new Error(msg);
    }
    setUser(data.user);
    await mergeGuestCartIfAny();
    return { isNewUser: Boolean(data.isNewUser) };
  };

  const login = async (email: string, password: string) => {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Unable to sign in.');
    }
    setUser(data.user);
    await mergeGuestCartIfAny();
  };

  const register = async (input: {
    fullName: string;
    email: string;
    phone?: string;
    password: string;
  }) => {
    const res = await fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(input),
    });
    const data = await res.json();
    if (!res.ok) {
      const msg = data.details?.[0]?.message || data.error || 'Registration failed.';
      throw new Error(msg);
    }
    setUser(data.user);
    await mergeGuestCartIfAny();
  };

  const logout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } finally {
      setUser(null);
    }
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, refreshUser, requestOtp, verifyOtp, login, register, logout }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
}
