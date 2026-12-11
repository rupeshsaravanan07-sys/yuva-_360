import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

export interface CustomerUser {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  emailVerified?: boolean;
  hasPassword?: boolean;
  googleLinked?: boolean;
}

interface AuthContextValue {
  user: CustomerUser | null;
  loading: boolean;
  refreshUser: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  register: (input: {
    fullName: string;
    email: string;
    phone?: string;
    password: string;
  }) => Promise<{ devVerifyToken?: string }>;
  verifyEmail: (token: string) => Promise<string>;
  resendVerification: (email?: string) => Promise<{ message: string; devVerifyToken?: string }>;
  confirmGoogleLinkWithPassword: (input: {
    linkToken: string;
    password: string;
  }) => Promise<{ redirect: string }>;
  requestGoogleLinkEmail: (
    linkToken: string,
  ) => Promise<{ message: string; devEmailLinkToken?: string }>;
  verifyGoogleLinkEmail: (token: string) => Promise<string>;
  completeOAuthSession: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const OAUTH_CART_MERGE_KEY = 'yuva360_oauth_cart_merge';
const GUEST_CART_MAX_ITEM_QTY = 20;

export function normalizeGuestCartItemsForMerge(rawItems: unknown[]): Array<{
  productId: string;
  variantId: string | null;
  quantity: number;
}> {
  const deduped = new Map<
    string,
    { productId: string; variantId: string | null; quantity: number }
  >();
  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const candidate = entry as { productId?: unknown; variantId?: unknown; quantity?: unknown };
    const productId = typeof candidate.productId === 'string' ? candidate.productId.trim() : '';
    if (!productId) continue;
    const rawVariant = typeof candidate.variantId === 'string' ? candidate.variantId.trim() : '';
    const variantId = rawVariant.length > 0 ? rawVariant : null;
    const numericQty = Number(candidate.quantity);
    const quantity = Number.isFinite(numericQty)
      ? Math.min(GUEST_CART_MAX_ITEM_QTY, Math.max(1, Math.trunc(numericQty)))
      : 1;
    const key = `${productId}::${variantId ?? ''}`;
    const existing = deduped.get(key);
    if (existing) {
      existing.quantity = Math.min(GUEST_CART_MAX_ITEM_QTY, existing.quantity + quantity);
    } else {
      deduped.set(key, { productId, variantId, quantity });
    }
  }
  return Array.from(deduped.values());
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<CustomerUser | null>(null);
  const [loading, setLoading] = useState(true);

  const clearPendingOAuthCartMerge = () => {
    try {
      sessionStorage.removeItem(OAUTH_CART_MERGE_KEY);
    } catch {
      // Ignore storage errors
    }
  };

  const mergeGuestCartIfAny = async (): Promise<boolean> => {
    try {
      const raw = localStorage.getItem('apex_arena_cart_v1');
      if (!raw) return true;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed) || parsed.length === 0) return true;
      const normalized = normalizeGuestCartItemsForMerge(parsed);
      if (normalized.length === 0) {
        localStorage.removeItem('apex_arena_cart_v1');
        return true;
      }
      const res = await fetch('/api/cart/merge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ items: normalized }),
      });
      if (res.ok) {
        localStorage.removeItem('apex_arena_cart_v1');
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  const refreshUser = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'include' });
      if (res.ok) {
        const data = await res.json();
        let shouldMergeGuestCart = false;
        try {
          shouldMergeGuestCart = sessionStorage.getItem(OAUTH_CART_MERGE_KEY) === '1';
        } catch {
          // Ignore storage errors
        }
        if (data.user && shouldMergeGuestCart) {
          const merged = await mergeGuestCartIfAny();
          if (merged) {
            clearPendingOAuthCartMerge();
          }
        }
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

  const completeOAuthSession = async () => {
    clearPendingOAuthCartMerge();
    await refreshUser();
    await mergeGuestCartIfAny();
  };

  const login = async (email: string, password: string) => {
    clearPendingOAuthCartMerge();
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
    await mergeGuestCartIfAny();
    setUser(data.user);
  };

  const register = async (input: {
    fullName: string;
    email: string;
    phone?: string;
    password: string;
  }): Promise<{ devVerifyToken?: string }> => {
    clearPendingOAuthCartMerge();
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
    await mergeGuestCartIfAny();
    setUser(data.user);
    return { devVerifyToken: data.devVerifyToken };
  };

  const verifyEmail = async (token: string): Promise<string> => {
    const res = await fetch('/api/auth/verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ token }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Email verification failed.');
    }
    await refreshUser();
    return data.message || 'Email verified successfully.';
  };

  const resendVerification = async (
    email?: string,
  ): Promise<{ message: string; devVerifyToken?: string }> => {
    const res = await fetch('/api/auth/resend-verification', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(email ? { email } : {}),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Unable to resend verification email.');
    }
    return { message: data.message, devVerifyToken: data.devVerifyToken };
  };

  const confirmGoogleLinkWithPassword = async (input: {
    linkToken: string;
    password: string;
  }): Promise<{ redirect: string }> => {
    clearPendingOAuthCartMerge();
    const res = await fetch('/api/auth/google/link-confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(input),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Unable to link Google account.');
    }
    await mergeGuestCartIfAny();
    setUser(data.user);
    return { redirect: data.redirect || '/account' };
  };

  const requestGoogleLinkEmail = async (
    linkToken: string,
  ): Promise<{ message: string; devEmailLinkToken?: string }> => {
    const res = await fetch('/api/auth/google/link-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ linkToken }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Unable to send confirmation email.');
    }
    return { message: data.message, devEmailLinkToken: data.devEmailLinkToken };
  };

  const verifyGoogleLinkEmail = async (token: string): Promise<string> => {
    clearPendingOAuthCartMerge();
    const res = await fetch('/api/auth/google/link-verify-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ token }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Unable to verify Google account link.');
    }
    await mergeGuestCartIfAny();
    setUser(data.user);
    return data.message || 'Google Sign-In linked to your account.';
  };

  const logout = async () => {
    clearPendingOAuthCartMerge();
    try {
      await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
    } finally {
      setUser(null);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        refreshUser,
        login,
        register,
        verifyEmail,
        resendVerification,
        confirmGoogleLinkWithPassword,
        requestGoogleLinkEmail,
        verifyGoogleLinkEmail,
        completeOAuthSession,
        logout,
      }}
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
