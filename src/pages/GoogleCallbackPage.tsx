import React, { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export const GoogleCallbackPage: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { completeOAuthSession } = useAuth();

  useEffect(() => {
    const status = searchParams.get('status') || 'error';
    const error = searchParams.get('error') || '';
    const redirect = searchParams.get('redirect') || '/';
    const safeRedirect =
      redirect.startsWith('/') && !redirect.startsWith('//') ? redirect : '/';
    const linkToken = searchParams.get('linkToken') || '';
    const email = searchParams.get('email') || '';
    const hasPassword = searchParams.get('hasPassword') !== '0';

    if (window.opener && !window.opener.closed) {
      window.opener.postMessage(
        {
          type: 'yuva360-google-auth',
          status,
          error,
          redirect: safeRedirect,
          linkToken,
          email,
          hasPassword,
        },
        window.location.origin,
      );
      window.close();
      return;
    }

    (async () => {
      if (status === 'success') {
        await completeOAuthSession();
        navigate(safeRedirect, { replace: true });
      } else if (status === 'link_required' && linkToken) {
        const qs = new URLSearchParams({
          mode: 'link-google',
          linkToken,
          email,
          hasPassword: hasPassword ? '1' : '0',
          redirect: safeRedirect,
        });
        navigate(`/login?${qs.toString()}`, { replace: true });
      } else {
        navigate(
          `/login?googleError=${encodeURIComponent(
            status === 'cancelled'
              ? 'Google sign-in was cancelled.'
              : error || 'Google authentication failed.',
          )}`,
          { replace: true },
        );
      }
    })();
  }, [searchParams, navigate, completeOAuthSession]);

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#050507] px-4 text-sm text-zinc-300">
      Completing Google Sign-In...
    </div>
  );
};
