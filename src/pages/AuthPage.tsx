import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Phone,
  ShieldCheck,
  User,
  ArrowRight,
  CheckCircle2,
  AlertTriangle,
  Mail,
  Lock,
  RefreshCw,
  Shield,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';

type AuthMode = 'login' | 'register' | 'forgot' | 'reset';

interface AuthPageProps {
  initialMode: AuthMode;
}

export const AuthPage: React.FC<AuthPageProps> = ({ initialMode }) => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { requestOtp, verifyOtp, login } = useAuth();

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [useEmailFallback, setUseEmailFallback] = useState(false);

  // Phone + OTP state
  const [phone, setPhone] = useState('');
  const [otp, setOtp] = useState('');
  const [fullName, setFullName] = useState('');
  const [otpStep, setOtpStep] = useState<'phone' | 'verify'>('phone');
  const [isExistingUser, setIsExistingUser] = useState(true);
  const [devOtpPreview, setDevOtpPreview] = useState<string | null>(null);
  const [resendCooldown, setResendCooldown] = useState(0);

  // Email fallback / legacy reset state
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [resetToken, setResetToken] = useState(searchParams.get('token') || '');
  const [newPassword, setNewPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [devToken, setDevToken] = useState<string | null>(null);

  useEffect(() => {
    setMode(initialMode);
    setError(null);
    setMessage(null);
    if (initialMode === 'forgot' || initialMode === 'reset') {
      setUseEmailFallback(true);
    } else {
      setUseEmailFallback(false);
    }
  }, [initialMode]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  const rawRedirect = searchParams.get('redirect') || '/';
  const safeRedirect =
    rawRedirect.startsWith('/') && !rawRedirect.startsWith('//') ? rawRedirect : '/';

  const handleRequestOtp = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    setMessage(null);
    setDevOtpPreview(null);
    setSubmitting(true);

    try {
      const result = await requestOtp(phone);
      setIsExistingUser(result.isExistingUser);
      setOtpStep('verify');
      setOtp('');
      setResendCooldown(30);
      setMessage(result.message);
      if (result.devOtp) {
        setDevOtpPreview(result.devOtp);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send OTP.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await verifyOtp({
        phone,
        otp,
        ...(!isExistingUser && fullName.trim().length >= 2 ? { fullName: fullName.trim() } : {}),
      });
      navigate(safeRedirect);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid OTP.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleEmailAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setMessage(null);
    setSubmitting(true);

    try {
      if (mode === 'forgot') {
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
      } else {
        await login(email, password);
        navigate(safeRedirect);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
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
            <Shield className="h-3.5 w-3.5" /> Admin
          </Link>
        </div>
        <span className="font-mono-label text-[11px] tracking-[0.22em] text-[#C8FF00] uppercase">
          // WhatsApp OTP Access
        </span>
        <h1 className="mt-2 font-display text-4xl font-extrabold tracking-tight text-white uppercase">
          {!useEmailFallback
            ? otpStep === 'phone'
              ? mode === 'register'
                ? 'Join With WhatsApp'
                : 'Sign In With WhatsApp'
              : 'Enter OTP'
            : mode === 'forgot'
              ? 'Forgot Password'
              : mode === 'reset'
                ? 'Reset Password'
                : 'Email Sign In'}
        </h1>
        <p className="mt-2 text-xs leading-relaxed text-zinc-400">
          {!useEmailFallback
            ? otpStep === 'phone'
              ? 'Enter your 10-digit WhatsApp number to receive a 6-digit verification OTP.'
              : `Verify the 6-digit code sent to WhatsApp +91 ${phone} to access your account & orders.`
            : mode === 'forgot'
              ? 'Enter your registered email to issue a password reset token.'
              : mode === 'reset'
                ? 'Enter your reset token and choose a new 8+ character password.'
                : 'Sign in using your registered email and password.'}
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
            {devOtpPreview && (
              <div className="flex items-center justify-between gap-2 rounded-xl bg-black/50 p-2.5 font-mono text-xs text-[#C8FF00]">
                <span>Preview OTP: <strong>{devOtpPreview}</strong></span>
                <button
                  type="button"
                  onClick={() => setOtp(devOtpPreview)}
                  className="rounded-lg bg-[#C8FF00] px-2.5 py-1 font-sans text-[11px] font-bold text-black uppercase"
                >
                  Fill OTP
                </button>
              </div>
            )}
            {devToken && (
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
                  Use token now →
                </button>
              </div>
            )}
          </div>
        )}

        {!useEmailFallback ? (
          otpStep === 'phone' ? (
            <form onSubmit={handleRequestOtp} className="mt-6 space-y-4">
              <label className="block">
                <span className="text-xs font-medium text-zinc-300">WhatsApp Number (India +91)</span>
                <div className="relative mt-1.5 flex items-center">
                  <Phone className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                  <span className="pointer-events-none absolute top-1/2 left-10 -translate-y-1/2 text-sm font-semibold text-zinc-400">
                    +91
                  </span>
                  <input
                    type="tel"
                    inputMode="numeric"
                    autoComplete="tel-national"
                    required
                    pattern="[6-9][0-9]{9}"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value.replace(/\D/g, '').slice(0, 10))}
                    placeholder="9876543210"
                    className="w-full rounded-full border border-white/15 bg-black/50 py-3.5 pr-4 pl-20 text-base tracking-wider text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
                  />
                </div>
              </label>

              <button
                type="submit"
                disabled={submitting || phone.length !== 10}
                className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#C8FF00] px-6 py-3.5 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d] disabled:opacity-60"
              >
                {submitting ? 'Sending OTP...' : 'Send WhatsApp OTP'}
                <ArrowRight className="h-4 w-4" />
              </button>
            </form>
          ) : (
            <form onSubmit={handleVerifyOtp} className="mt-6 space-y-4">
              <div className="flex items-center justify-between rounded-2xl border border-white/10 bg-black/40 px-4 py-2.5 text-xs">
                <span className="text-zinc-300">
                  Mobile: <strong className="font-mono text-white">+91 {phone}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setOtpStep('phone');
                    setOtp('');
                    setDevOtpPreview(null);
                    setError(null);
                    setMessage(null);
                  }}
                  className="font-semibold text-[#C8FF00] hover:underline"
                >
                  Change
                </button>
              </div>

              {!isExistingUser && (
                <label className="block">
                  <span className="text-xs font-medium text-zinc-300">Your Name</span>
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
              )}

              <label className="block">
                <span className="text-xs font-medium text-zinc-300">6-Digit OTP</span>
                <div className="relative mt-1.5">
                  <ShieldCheck className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    required
                    pattern="[0-9]{6}"
                    maxLength={6}
                    value={otp}
                    onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder="••••••"
                    className="w-full rounded-full border border-white/15 bg-black/50 py-3.5 pr-4 pl-11 font-mono text-lg tracking-[0.4em] text-white placeholder-zinc-500 outline-none focus:border-[#C8FF00]"
                  />
                </div>
              </label>

              <button
                type="submit"
                disabled={submitting || otp.length !== 6}
                className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#C8FF00] px-6 py-3.5 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d] disabled:opacity-60"
              >
                {submitting ? 'Verifying...' : 'Verify & Continue'}
                <ArrowRight className="h-4 w-4" />
              </button>

              <button
                type="button"
                disabled={resendCooldown > 0 || submitting}
                onClick={() => handleRequestOtp()}
                className="inline-flex w-full items-center justify-center gap-1.5 py-2 text-xs text-zinc-400 hover:text-[#C8FF00] disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {resendCooldown > 0 ? `Resend OTP in ${resendCooldown}s` : 'Resend OTP'}
              </button>
            </form>
          )
        ) : (
          <form onSubmit={handleEmailAuthSubmit} className="mt-6 space-y-4">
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

            {(mode === 'login' || mode === 'register') && (
              <label className="block">
                <span className="text-xs font-medium text-zinc-300">Password</span>
                <div className="relative mt-1.5">
                  <Lock className="pointer-events-none absolute top-1/2 left-4 h-4 w-4 -translate-y-1/2 text-zinc-500" />
                  <input
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Minimum 8 characters"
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
                    placeholder="Paste reset token"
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

            <button
              type="submit"
              disabled={submitting}
              className="inline-flex w-full items-center justify-center gap-2 rounded-full bg-[#C8FF00] px-6 py-3.5 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d] disabled:opacity-60"
            >
              {submitting
                ? 'Processing...'
                : mode === 'forgot'
                  ? 'Send Reset Instructions'
                  : mode === 'reset'
                    ? 'Update Password'
                    : 'Sign In'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-5 text-xs text-zinc-400">
          {!useEmailFallback ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setUseEmailFallback(true);
                  setMode('login');
                  setError(null);
                  setMessage(null);
                }}
                className="hover:text-[#C8FF00]"
              >
                Use email &amp; password
              </button>
              <Link to="/shop" className="hover:text-white">
                Back to shop
              </Link>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  setUseEmailFallback(false);
                  setMode('login');
                  setError(null);
                  setMessage(null);
                }}
                className="text-[#C8FF00] hover:underline"
              >
                ← Back to Phone OTP
              </button>
              {mode === 'login' && (
                <Link to="/forgot-password" className="hover:text-white">
                  Forgot password?
                </Link>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
