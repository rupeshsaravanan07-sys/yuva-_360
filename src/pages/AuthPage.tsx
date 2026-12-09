import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Phone,
  User,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  Mail,
  Lock,
  Shield,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

type AuthMode =
  | 'login'
  | 'register'
  | 'forgot'
  | 'reset'
  | 'verify-email'
  | 'link-google'
  | 'verify-google-link';

interface AuthPageProps {
  initialMode: 'login' | 'register' | 'forgot' | 'reset' | 'verify-email';
}

export const AuthPage: React.FC<AuthPageProps> = ({ initialMode }) => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const {
    login,
    register,
    verifyEmail,
    confirmGoogleLinkWithPassword,
    requestGoogleLinkEmail,
    verifyGoogleLinkEmail,
    completeOAuthSession,
  } = useAuth();

  const urlMode = searchParams.get('mode');
  const resolvedInitialMode: AuthMode =
    urlMode === 'link-google'
      ? 'link-google'
      : urlMode === 'verify-google-link'
        ? 'verify-google-link'
        : initialMode;

  const [mode, setMode] = useState<AuthMode>(resolvedInitialMode);
  const [googleConfigured, setGoogleConfigured] = useState<boolean>(true);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState(searchParams.get('email') || '');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState(searchParams.get('token') || '');
  const [newPassword, setNewPassword] = useState('');
  const [linkToken, setLinkToken] = useState(searchParams.get('linkToken') || '');
  const [linkAccountHasPassword, setLinkAccountHasPassword] = useState(
    searchParams.get('hasPassword') !== '0',
  );

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [devToken, setDevToken] = useState<string | null>(null);

  const rawRedirect = searchParams.get('redirect') || '/';
  const safeRedirect =
    rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') ? rawRedirect : '/';

  useEffect(() => {
    const queryMode = searchParams.get('mode');
    if (queryMode === 'link-google') {
      setMode('link-google');
      setLinkToken(searchParams.get('linkToken') || '');
      setEmail(searchParams.get('email') || '');
      setLinkAccountHasPassword(searchParams.get('hasPassword') !== '0');
    } else if (queryMode === 'verify-google-link') {
      setMode('verify-google-link');
    } else {
      setMode(initialMode);
    }

    const googleError = searchParams.get('googleError');
    if (googleError) {
      setError(
        googleError === 'cancelled' ? 'Google sign-in was cancelled.' : googleError,
      );
    } else {
      setError(null);
    }
    setMessage(null);
    setDevToken(null);
    if (searchParams.get('token')) {
      setResetToken(searchParams.get('token') || '');
    }
  }, [initialMode, searchParams]);

  useEffect(() => {
    fetch('/api/auth/google/config')
      .then((r) => (r.ok ? r.json() : { configured: false }))
      .then((d) => setGoogleConfigured(Boolean(d.configured)))
      .catch(() => setGoogleConfigured(false));
  }, []);

  // Auto-handle /verify-email?token=... and /login?mode=verify-google-link&token=...
  useEffect(() => {
    const tokenParam = searchParams.get('token');
    if (!tokenParam) return;
    if (mode === 'verify-email') {
      setSubmitting(true);
      verifyEmail(tokenParam)
        .then((msg) => setMessage(msg))
        .catch((err) =>
          setError(err instanceof Error ? err.message : 'Email verification failed.'),
        )
        .finally(() => setSubmitting(false));
    } else if (mode === 'verify-google-link') {
      setSubmitting(true);
      verifyGoogleLinkEmail(tokenParam)
        .then((msg) => {
          setMessage(msg);
          setTimeout(() => navigate(safeRedirect, { replace: true }), 800);
        })
        .catch((err) =>
          setError(err instanceof Error ? err.message : 'Google account linking failed.'),
        )
        .finally(() => setSubmitting(false));
    }
  }, [mode, searchParams, verifyEmail, verifyGoogleLinkEmail, navigate, safeRedirect]);

  const handleGooglePopupMessage = useCallback(
    async (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const payload = event.data as {
        type?: string;
        status?: string;
        error?: string;
        redirect?: string;
        linkToken?: string;
        email?: string;
        hasPassword?: boolean;
      };
      if (payload?.type !== 'yuva360-google-auth') return;

      if (payload.status === 'success') {
        await completeOAuthSession();
        navigate(
          payload.redirect &&
            payload.redirect.startsWith('/') &&
            !payload.redirect.startsWith('//')
            ? payload.redirect
            : safeRedirect,
          { replace: true },
        );
      } else if (payload.status === 'link_required' && payload.linkToken) {
        setError(null);
        setMessage(
          `An account already exists for ${payload.email}. Confirm ownership below to link Google Sign-In safely.`,
        );
        setMode('link-google');
        setLinkToken(payload.linkToken);
        setEmail(payload.email || '');
        setLinkAccountHasPassword(payload.hasPassword !== false);
        setPassword('');
      } else {
        setError(
          payload.status === 'cancelled'
            ? 'Google sign-in was cancelled.'
            : payload.error || 'Google authentication failed.',
        );
      }
    },
    [completeOAuthSession, navigate, safeRedirect],
  );

  useEffect(() => {
    window.addEventListener('message', handleGooglePopupMessage);
    return () => window.removeEventListener('message', handleGooglePopupMessage);
  }, [handleGooglePopupMessage]);

  const handleContinueWithGoogle = () => {
    setError(null);
    setMessage(null);
    const startUrl = `/api/auth/google?redirect=${encodeURIComponent(safeRedirect)}&popup=1`;
    const popup = window.open(
      startUrl,
      'yuva360_google_auth',
      'width=520,height=640,menubar=no,toolbar=no',
    );
    if (!popup) {
      window.location.assign(
        `/api/auth/google?redirect=${encodeURIComponent(safeRedirect)}`,
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setDevToken(null);
    setSubmitting(true);

    try {
      if (mode === 'login') {
        await login(email, password);
        navigate(safeRedirect);
      } else if (mode === 'register') {
        const res = await register({
          fullName,
          email,
          ...(phone.trim() ? { phone: phone.trim() } : {}),
          password,
        });
        if (res.devVerifyToken) {
          setDevToken(res.devVerifyToken);
        }
        navigate(safeRedirect);
      } else if (mode === 'forgot') {
        const res = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Request failed');
        setMessage(data.message);
        if (data.devResetToken) {
          setDevToken(data.devResetToken);
          setResetToken(data.devResetToken);
        }
      } else if (mode === 'reset') {
        const res = await fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: resetToken, newPassword }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Reset failed');
        setMessage(data.message);
        setMode('login');
        setPassword('');
      } else if (mode === 'link-google') {
        const linked = await confirmGoogleLinkWithPassword({
          linkToken,
          password,
        });
        navigate(linked.redirect || safeRedirect, { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSendGoogleLinkEmail = async () => {
    setError(null);
    setMessage(null);
    setSubmitting(true);
    try {
      const res = await requestGoogleLinkEmail(linkToken);
      setMessage(res.message);
      if (res.devEmailLinkToken) {
        setDevToken(res.devEmailLinkToken);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send linking email.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#050507] px-4 pt-28 pb-20">
      <div className="arena-card w-full max-w-md rounded-3xl p-7 sm:p-9">
        <div className="mb-5 grid grid-cols-2 gap-1.5 rounded-full border border-white/10 bg-black/50 p-1 text-xs font-bold uppercase">
          <span className="inline-flex items-center justify-center gap-1.5 rounded-full bg-[#C8FF00] py-2 text-black">
            <User className="h-3.5 w-3.5" /> Customer
          </span>
          <Link
            to="/admin/login"
            className="inline-flex items-center justify-center gap-1.5 rounded-full py-2 text-zinc-300 transition hover:text-[#C8FF00]"
          >
            <Shield className="h-3.5 w-3.5" /> Admin / Staff
          </Link>
        </div>

        {(mode === 'login' || mode === 'register') && (
          <div className="mb-4 grid grid-cols-2 gap-2 border-b border-white/10 pb-3 text-xs font-bold uppercase">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setError(null);
                setMessage(null);
              }}
              className={`rounded-xl py-2 ${
                mode === 'login'
                  ? 'border border-[#C8FF00]/40 bg-[#C8FF00]/10 text-[#C8FF00]'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setError(null);
                setMessage(null);
              }}
              className={`rounded-xl py-2 ${
                mode === 'register'
                  ? 'border border-[#C8FF00]/40 bg-[#C8FF00]/10 text-[#C8FF00]'
                  : 'text-zinc-400 hover:text-white'
              }`}
            >
              Create Account
            </button>
          </div>
        )}

        <span className="font-mono-label text-[11px] tracking-[0.22em] text-[#C8FF00] uppercase">
          // Yuva360 Account Access
        </span>
        <h1 className="mt-2 font-display text-3xl font-extrabold tracking-tight text-white uppercase sm:text-4xl">
          {mode === 'register'
            ? 'Join Yuva360'
            : mode === 'forgot'
              ? 'Forgot Password'
              : mode === 'reset'
                ? 'Reset Password'
                : mode === 'verify-email'
                  ? 'Email Verification'
                  : mode === 'link-google'
                    ? 'Link Google Account'
                    : mode === 'verify-google-link'
                      ? 'Confirm Google Link'
                      : 'Sign In'}
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-zinc-400">
          {mode === 'register'
            ? 'Create your customer account with email & password or Continue with Google.'
            : mode === 'forgot'
              ? 'Enter your email address and we will email you a password reset link.'
              : mode === 'reset'
                ? 'Enter your reset token and choose a new 8+ character password.'
                : mode === 'verify-email'
                  ? 'Confirming your email address...'
                  : mode === 'link-google'
                    ? `An existing customer account (${email}) shares this email. Verify ownership to safely connect Google Sign-In without losing your orders.`
                    : mode === 'verify-google-link'
                      ? 'Completing Google Sign-In verification...'
                      : 'Sign in with your email & password or Continue with Google.'}
        </p>

        {error && (
          <div className="mt-5 flex items-start gap-2.5 rounded-2xl border border-red-500/30 bg-red-500/10 p-3.5 text-xs text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        {message && (
          <div className="mt-5 space-y-2 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-200">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
              <span>{message}</span>
            </div>
            {devToken && mode === 'forgot' && (
              <div className="rounded-xl bg-black/50 p-2.5 font-mono text-[11px] break-all text-[#C8FF00]">
                Dev Reset Token: {devToken}
                <button
                  type="button"
                  onClick={() => {
                    setMode('reset');
                    setMessage(null);
                  }}
                  className="mt-2 block font-sans text-xs font-bold text-white underline"
                >
                  Reset password now →
                </button>
              </div>
            )}
          </div>
        )}

        {(mode === 'login' || mode === 'register') && (
          <div className="mt-5">
            <button
              type="button"
              disabled={!googleConfigured || submitting}
              onClick={handleContinueWithGoogle}
              className="inline-flex w-full items-center justify-center gap-2.5 rounded-full border border-white/20 bg-white px-5 py-3 text-xs font-bold text-zinc-900 transition hover:bg-zinc-100 disabled:opacity-50"
            >
              <svg viewBox="0 0 24 24" className="h-4 w-4" aria-hidden="true">
                <path
                  fill="#4285F4"
                  d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
                />
                <path
                  fill="#34A853"
                  d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
                />
                <path
                  fill="#EA4335"
                  d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
                />
              </svg>
              Continue with Google
            </button>
            {!googleConfigured && (
              <p className="mt-1.5 text-center text-[11px] text-zinc-500">
                Google Sign-In awaits OAuth configuration.
              </p>
            )}
            <div className="my-5 flex items-center gap-3 text-[10px] tracking-widest text-zinc-500 uppercase">
              <div className="h-px flex-1 bg-white/10" />
              <span>or with email</span>
              <div className="h-px flex-1 bg-white/10" />
            </div>
          </div>
        )}

        {mode !== 'verify-email' && mode !== 'verify-google-link' && (
          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <>
                <label className="block">
                  <span className="text-xs font-medium text-zinc-300">Full Name</span>
                  <div className="relative mt-1.5">
                    <User className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="text"
                      required
                      minLength={2}
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      placeholder="Karthik Subramanian"
                      className="w-full rounded-full border border-white/15 bg-black/50 py-3 pr-4 pl-11 text-sm text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
                    />
                  </div>
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-zinc-300">
                    Mobile Number (Optional, +91)
                  </span>
                  <div className="relative mt-1.5">
                    <Phone className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="tel"
                      inputMode="numeric"
                      pattern="([6-9][0-9]{9})?"
                      value={phone}
                      onChange={(e) =>
                        setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))
                      }
                      placeholder="9876543210"
                      className="w-full rounded-full border border-white/15 bg-black/50 py-3 pr-4 pl-11 text-sm text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
                    />
                  </div>
                </label>
              </>
            )}

            {(mode === 'login' || mode === 'register' || mode === 'forgot') && (
              <label className="block">
                <span className="text-xs font-medium text-zinc-300">Email Address</span>
                <div className="relative mt-1.5">
                  <Mail className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="athlete@domain.com"
                    className="w-full rounded-full border border-white/15 bg-black/50 py-3 pr-4 pl-11 text-sm text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
                  />
                </div>
              </label>
            )}

            {((mode === 'login' || mode === 'register') ||
              (mode === 'link-google' && linkAccountHasPassword)) && (
              <label className="block">
                <span className="text-xs font-medium text-zinc-300">
                  {mode === 'link-google' ? 'Existing Account Password' : 'Password'}
                </span>
                <div className="relative mt-1.5">
                  <Lock className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="password"
                    required
                    minLength={mode === 'register' ? 8 : 1}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      mode === 'register' ? 'Minimum 8 characters' : 'Enter password'
                    }
                    className="w-full rounded-full border border-white/15 bg-black/50 py-3 pr-4 pl-11 text-sm text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
                  />
                </div>
              </label>
            )}

            {mode === 'reset' && (
              <>
                <label className="block">
                  <span className="text-xs font-medium text-zinc-300">Reset Token</span>
                  <input
                    type="text"
                    required
                    value={resetToken}
                    onChange={(e) => setResetToken(e.target.value)}
                    placeholder="Paste reset token from your email"
                    className="mt-1.5 w-full rounded-full border border-white/15 bg-black/50 px-4 py-3 font-mono text-xs text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
                  />
                </label>
                <label className="block">
                  <span className="text-xs font-medium text-zinc-300">New Password</span>
                  <input
                    type="password"
                    required
                    minLength={8}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
                    className="mt-1.5 w-full rounded-full border border-white/15 bg-black/50 px-4 py-3 text-sm text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
                  />
                </label>
              </>
            )}

            {!(mode === 'link-google' && !linkAccountHasPassword) && (
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#C8FF00] px-6 py-3.5 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d] disabled:opacity-60"
              >
                {submitting
                  ? 'Processing...'
                  : mode === 'register'
                    ? 'Create Account'
                    : mode === 'forgot'
                      ? 'Send Reset Email'
                      : mode === 'reset'
                        ? 'Update Password'
                        : mode === 'link-google'
                          ? 'Verify & Link Google Account'
                          : 'Sign In'}
                <ArrowRight className="h-4 w-4" />
              </button>
            )}

            {mode === 'link-google' && (
              <button
                type="button"
                disabled={submitting}
                onClick={handleSendGoogleLinkEmail}
                className="inline-flex w-full items-center justify-center gap-2 rounded-full border border-white/20 px-5 py-3 text-xs font-bold text-white uppercase hover:border-[#C8FF00] hover:text-[#C8FF00] disabled:opacity-60"
              >
                <ShieldCheck className="h-4 w-4" />
                Or Email Me a Link Confirmation
              </button>
            )}
          </form>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-5 text-xs text-zinc-400">
          {mode === 'login' ? (
            <>
              <Link to="/forgot-password" className="hover:text-[#C8FF00]">
                Forgot password?
              </Link>
              <Link to="/shop" className="hover:text-white">
                Back to shop
              </Link>
            </>
          ) : (
            <>
              <Link to="/login" className="text-[#C8FF00] hover:underline">
                ← Back to Sign In
              </Link>
              <Link to="/shop" className="hover:text-white">
                Back to shop
              </Link>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
