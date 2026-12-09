import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Shield, Lock, Mail, AlertTriangle, ArrowRight } from 'lucide-react';
import { BrandLogo } from '../../components/BrandLogo';

export const AdminLoginPage: React.FC = () => {
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch('/api/admin/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Invalid administrator credentials.');
      }
      navigate('/admin');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#07080c] px-4 py-12 text-zinc-100">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#0e1017] p-8 shadow-2xl">
        <div className="mb-4">
          <BrandLogo size="sm" subtitle="Admin Portal" />
        </div>
        <div className="inline-flex items-center gap-2 rounded-full border border-[#C8FF00]/30 bg-[#C8FF00]/10 px-3 py-1 text-xs font-semibold text-[#C8FF00]">
          <Shield className="h-3.5 w-3.5" /> Admin &amp; Delivery Staff Portal
        </div>
        <h1 className="mt-4 font-display text-3xl font-extrabold tracking-tight text-white uppercase">
          Yuva360 Sports Club Staff
        </h1>
        <p className="mt-1.5 text-xs text-zinc-400">
          Sign in with your administrator or delivery team credentials. Public staff registration is disabled.
        </p>

        {error && (
          <div className="mt-4 flex items-start gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <label className="block">
            <span className="text-xs font-medium text-zinc-300">Admin Email</span>
            <div className="relative mt-1.5">
              <Mail className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@yuva360sports.in"
                className="w-full rounded-xl border border-white/15 bg-black/40 py-2.5 pr-4 pl-10 text-sm text-white outline-none focus:border-[#C8FF00]"
              />
            </div>
          </label>

          <label className="block">
            <span className="text-xs font-medium text-zinc-300">Password</span>
            <div className="relative mt-1.5">
              <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-zinc-500" />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-xl border border-white/15 bg-black/40 py-2.5 pr-4 pl-10 text-sm text-white outline-none focus:border-[#C8FF00]"
              />
            </div>
          </label>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#C8FF00] px-5 py-3 text-xs font-extrabold tracking-wider text-black uppercase transition hover:bg-[#d8ff4d] disabled:opacity-60"
          >
            {loading ? 'Verifying...' : 'Sign In to Dashboard'} <ArrowRight className="h-4 w-4" />
          </button>
        </form>

        <div className="mt-5 border-t border-white/10 pt-4 text-center text-xs text-zinc-400">
          <Link to="/login" className="hover:text-[#C8FF00]">
            ← Customer Sign In
          </Link>
        </div>
      </div>
    </div>
  );
};
