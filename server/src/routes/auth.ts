import crypto from 'crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { env, isResendConfigured, isGoogleAuthConfigured } from '../config/env';
import {
  CUSTOMER_COOKIE_NAME,
  optionalCustomerAuth,
  requireCustomerAuth,
  signCustomerToken,
} from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { authRateLimiter } from '../middleware/rateLimit';
import {
  buildGoogleOAuthAuthorizeUrl,
  createGoogleEmailLinkToken,
  createGoogleLinkToken,
  createGoogleOAuthStateToken,
  exchangeGoogleAuthCode,
  verifyGoogleEmailLinkToken,
  verifyGoogleIdToken,
  verifyGoogleLinkToken,
  verifyGoogleOAuthStateToken,
  type VerifiedGoogleIdentity,
} from '../services/googleAuthService';
import {
  notifyGoogleLinkVerification,
  notifyPasswordReset,
  notifyRegistrationVerification,
} from '../services/notificationService';

const router = Router();
const GOOGLE_OAUTH_STATE_COOKIE = 'apex_google_oauth_state';

const registerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required').max(100),
  email: z.string().trim().toLowerCase().email('Valid email is required'),
  phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number')
    .optional()
    .or(z.literal('')),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters')
    .max(128),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

const verifyEmailSchema = z.object({
  token: z.string().trim().min(16, 'Invalid verification token'),
});

const resendVerificationSchema = z.object({
  email: z.string().trim().toLowerCase().email('Valid email is required').optional(),
});

const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email('Valid email is required'),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().min(16, 'Invalid reset token'),
  newPassword: z
    .string()
    .min(8, 'New password must be at least 8 characters')
    .max(128),
});

const verifyGoogleIdTokenSchema = z.object({
  idToken: z.string().trim().min(20, 'Google ID token is required'),
  redirect: z.string().trim().optional(),
});

const linkGoogleConfirmSchema = z.object({
  linkToken: z.string().trim().min(20, 'Missing account linking token'),
  password: z.string().min(1, 'Account password is required to verify ownership'),
});

const linkGoogleEmailRequestSchema = z.object({
  linkToken: z.string().trim().min(20, 'Missing account linking token'),
});

const linkGoogleEmailVerifySchema = z.object({
  token: z.string().trim().min(20, 'Invalid linking verification token'),
});

function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function shouldExposeTestToken(): boolean {
  return process.env.NODE_ENV === 'test' && !env.isProd && !isResendConfigured();
}

function setAuthCookie(res: import('express').Response, token: string) {
  res.cookie(CUSTOMER_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.isProd,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

function clearAuthCookie(res: import('express').Response) {
  res.clearCookie(CUSTOMER_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.isProd,
    path: '/',
  });
}

function getSafeFrontendUrl(): string {
  return (env.frontendUrl || 'http://localhost:5173').replace(/\/+$/, '');
}

function sanitizeRedirectPath(raw: unknown, fallback = '/'): string {
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//')) {
    return fallback;
  }
  return raw;
}

type GoogleResolveResult =
  | {
      status: 'authenticated';
      isNewUser: boolean;
      user: {
        id: string;
        fullName: string;
        email: string | null;
        phone: string | null;
        emailVerified: boolean;
        hasPassword: boolean;
        googleLinked: boolean;
        createdAt: Date;
      };
      token: string;
    }
  | {
      status: 'link_required';
      email: string;
      userId: string;
      hasPassword: boolean;
      linkToken: string;
    }
  | {
      status: 'error';
      statusCode: number;
      code: string;
      message: string;
    };

async function resolveGoogleCustomerSignIn(
  identity: VerifiedGoogleIdentity,
  redirect: string,
): Promise<GoogleResolveResult> {
  // 1. Primary lookup: immutable Google subject ID
  const byGoogleId = await prisma.user.findUnique({
    where: { googleId: identity.sub },
    select: {
      id: true,
      fullName: true,
      email: true,
      phone: true,
      passwordHash: true,
      googleId: true,
      emailVerifiedAt: true,
      tokenVersion: true,
      isActive: true,
      createdAt: true,
    },
  });

  if (byGoogleId) {
    if (!byGoogleId.isActive) {
      return {
        status: 'error',
        statusCode: 403,
        code: 'ACCOUNT_DISABLED',
        message: 'This customer account is deactivated.',
      };
    }
    const token = signCustomerToken(byGoogleId.id, byGoogleId.tokenVersion);
    return {
      status: 'authenticated',
      isNewUser: false,
      user: {
        id: byGoogleId.id,
        fullName: byGoogleId.fullName,
        email: byGoogleId.email,
        phone: byGoogleId.phone,
        emailVerified: Boolean(byGoogleId.emailVerifiedAt),
        hasPassword: Boolean(byGoogleId.passwordHash),
        googleLinked: true,
        createdAt: byGoogleId.createdAt,
      },
      token,
    };
  }

  // 2. Check for existing account with the same verified email — DO NOT auto-link silently!
  const existingByEmail = await prisma.user.findUnique({
    where: { email: identity.email },
    select: {
      id: true,
      fullName: true,
      email: true,
      passwordHash: true,
      googleId: true,
      isActive: true,
    },
  });

  if (existingByEmail) {
    if (!existingByEmail.isActive) {
      return {
        status: 'error',
        statusCode: 403,
        code: 'ACCOUNT_DISABLED',
        message: 'This customer account is deactivated.',
      };
    }
    if (existingByEmail.googleId && existingByEmail.googleId !== identity.sub) {
      return {
        status: 'error',
        statusCode: 409,
        code: 'GOOGLE_ACCOUNT_MISMATCH',
        message:
          'This email address is already linked to a different Google account. Sign in with your original method.',
      };
    }

    const linkToken = createGoogleLinkToken({
      userId: existingByEmail.id,
      googleSub: identity.sub,
      email: identity.email,
      redirect,
    });
    return {
      status: 'link_required',
      email: identity.email,
      userId: existingByEmail.id,
      hasPassword: Boolean(existingByEmail.passwordHash),
      linkToken,
    };
  }

  // 3. Brand-new Google customer account (with atomic cart)
  const created = await prisma.$transaction(async (tx) => {
    const user = await tx.user.create({
      data: {
        fullName: identity.name,
        email: identity.email,
        googleId: identity.sub,
        emailVerifiedAt: new Date(),
        passwordHash: null,
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        tokenVersion: true,
        emailVerifiedAt: true,
        googleId: true,
        passwordHash: true,
        createdAt: true,
      },
    });
    await tx.cart.create({ data: { userId: user.id } });
    return user;
  });

  if (created.email) {
    notifyRegistrationVerification({
      userId: created.id,
      email: created.email,
      fullName: created.fullName,
      alreadyVerified: true,
    }).catch((err) => {
      console.error('Welcome email dispatch failed:', err);
    });
  }

  const token = signCustomerToken(created.id, created.tokenVersion);
  return {
    status: 'authenticated',
    isNewUser: true,
    user: {
      id: created.id,
      fullName: created.fullName,
      email: created.email,
      phone: created.phone,
      emailVerified: Boolean(created.emailVerifiedAt),
      hasPassword: Boolean(created.passwordHash),
      googleLinked: Boolean(created.googleId),
      createdAt: created.createdAt,
    },
    token,
  };
}

// POST /api/auth/register
router.post('/register', authRateLimiter, validateBody(registerSchema), async (req, res) => {
  try {
    const { fullName, email, phone, password } = req.body as z.infer<typeof registerSchema>;
    const cleanPhone = phone && phone.length > 0 ? phone : null;

    const existing = await prisma.user.findFirst({
      where: cleanPhone ? { OR: [{ email }, { phone: cleanPhone }] } : { email },
      select: { id: true, email: true, phone: true },
    });

    if (existing) {
      res.status(409).json({
        error:
          existing.email === email
            ? 'An account with this email already exists.'
            : 'An account with this phone number already exists.',
      });
      return;
    }

    const passwordHash = await bcrypt.hash(password, 12);
    const rawVerifyToken = crypto.randomBytes(32).toString('hex');
    const emailVerifyTokenHash = hashToken(rawVerifyToken);
    const emailVerifyTokenExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          fullName,
          email,
          phone: cleanPhone,
          passwordHash,
          emailVerifyTokenHash,
          emailVerifyTokenExpiresAt,
        },
        select: {
          id: true,
          fullName: true,
          email: true,
          phone: true,
          googleId: true,
          emailVerifiedAt: true,
          passwordHash: true,
          tokenVersion: true,
          createdAt: true,
        },
      });
      await tx.cart.create({ data: { userId: created.id } });
      return created;
    });

    const verificationUrl = `${getSafeFrontendUrl()}/verify-email?token=${encodeURIComponent(rawVerifyToken)}`;
    notifyRegistrationVerification({
      userId: user.id,
      email: user.email!,
      fullName: user.fullName,
      verificationUrl,
      alreadyVerified: false,
    }).catch((err) => {
      console.error('Registration verification email failed:', err);
    });

    const token = signCustomerToken(user.id, user.tokenVersion);
    setAuthCookie(res, token);

    const exposeDevToken = shouldExposeTestToken();
    res.status(201).json({
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        emailVerified: Boolean(user.emailVerifiedAt),
        hasPassword: Boolean(user.passwordHash),
        googleLinked: Boolean(user.googleId),
        createdAt: user.createdAt,
      },
      token,
      ...(exposeDevToken ? { devVerifyToken: rawVerifyToken } : {}),
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Unable to register customer account.' });
  }
});

// POST /api/auth/verify-email
router.post(
  '/verify-email',
  authRateLimiter,
  validateBody(verifyEmailSchema),
  async (req, res) => {
    try {
      const { token } = req.body as z.infer<typeof verifyEmailSchema>;
      const tokenHash = hashToken(token);

      const user = await prisma.user.findFirst({
        where: {
          emailVerifyTokenHash: tokenHash,
          emailVerifyTokenExpiresAt: { gt: new Date() },
          isActive: true,
        },
        select: { id: true },
      });

      if (!user) {
        res.status(400).json({ error: 'Verification link is invalid or has expired.' });
        return;
      }

      await prisma.user.update({
        where: { id: user.id },
        data: {
          emailVerifiedAt: new Date(),
          emailVerifyTokenHash: null,
          emailVerifyTokenExpiresAt: null,
        },
      });

      res.json({ message: 'Email address verified successfully.' });
    } catch (err) {
      console.error('Verify email error:', err);
      res.status(500).json({ error: 'Unable to verify email address.' });
    }
  },
);

// POST /api/auth/resend-verification
router.post(
  '/resend-verification',
  authRateLimiter,
  optionalCustomerAuth,
  validateBody(resendVerificationSchema),
  async (req, res) => {
    try {
      const { email } = req.body as z.infer<typeof resendVerificationSchema>;
      const targetEmail = req.customer?.email || email;
      if (!targetEmail) {
        res.status(400).json({ error: 'Email address is required.' });
        return;
      }

      const user = await prisma.user.findUnique({
        where: { email: targetEmail },
        select: { id: true, email: true, fullName: true, emailVerifiedAt: true, isActive: true },
      });

      let devVerifyToken: string | undefined;
      if (user && user.isActive && !user.emailVerifiedAt && user.email) {
        const rawVerifyToken = crypto.randomBytes(32).toString('hex');
        await prisma.user.update({
          where: { id: user.id },
          data: {
            emailVerifyTokenHash: hashToken(rawVerifyToken),
            emailVerifyTokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          },
        });
        const verificationUrl = `${getSafeFrontendUrl()}/verify-email?token=${encodeURIComponent(rawVerifyToken)}`;
        await notifyRegistrationVerification({
          userId: user.id,
          email: user.email,
          fullName: user.fullName,
          verificationUrl,
          alreadyVerified: false,
        }).catch((err) => {
          console.error('Resend verification email error:', err);
        });
        if (shouldExposeTestToken()) {
          devVerifyToken = rawVerifyToken;
        }
      }

      res.json({
        message: 'If that email awaits verification, a verification link has been sent.',
        ...(devVerifyToken ? { devVerifyToken } : {}),
      });
    } catch (err) {
      console.error('Resend verification error:', err);
      res.status(500).json({ error: 'Unable to resend verification email.' });
    }
  },
);

// POST /api/auth/login
router.post('/login', authRateLimiter, validateBody(loginSchema), async (req, res) => {
  try {
    const { email, password } = req.body as z.infer<typeof loginSchema>;
    const user = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        googleId: true,
        emailVerifiedAt: true,
        passwordHash: true,
        tokenVersion: true,
        isActive: true,
      },
    });

    if (!user || !user.isActive || !user.passwordHash) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = signCustomerToken(user.id, user.tokenVersion);
    setAuthCookie(res, token);

    res.json({
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        emailVerified: Boolean(user.emailVerifiedAt),
        hasPassword: true,
        googleLinked: Boolean(user.googleId),
      },
      token,
    });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Unable to sign in right now.' });
  }
});

// POST /api/auth/logout
router.post('/logout', optionalCustomerAuth, async (req, res) => {
  try {
    if (req.customer) {
      await prisma.user.update({
        where: { id: req.customer.id },
        data: { tokenVersion: { increment: 1 } },
      });
    }
    clearAuthCookie(res);
    res.json({ message: 'Logged out successfully.' });
  } catch {
    clearAuthCookie(res);
    res.json({ message: 'Logged out.' });
  }
});

// GET /api/auth/me (protected)
router.get('/me', requireCustomerAuth, (req, res) => {
  res.json({ user: req.customer });
});

// POST /api/auth/forgot-password
router.post(
  '/forgot-password',
  authRateLimiter,
  validateBody(forgotPasswordSchema),
  async (req, res) => {
    try {
      const { email } = req.body as z.infer<typeof forgotPasswordSchema>;
      const user = await prisma.user.findUnique({
        where: { email },
        select: { id: true, email: true, fullName: true, isActive: true },
      });

      let devResetToken: string | undefined;

      if (user && user.isActive && user.email) {
        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = hashToken(rawToken);
        const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

        await prisma.user.update({
          where: { id: user.id },
          data: {
            resetTokenHash: tokenHash,
            resetTokenExpiresAt: expiresAt,
          },
        });

        const resetUrl = `${getSafeFrontendUrl()}/reset-password?token=${encodeURIComponent(rawToken)}`;
        await notifyPasswordReset({
          userId: user.id,
          email: user.email,
          fullName: user.fullName,
          resetUrl,
        }).catch((err) => {
          console.error('Password reset email dispatch failed:', err);
        });

        if (shouldExposeTestToken()) {
          devResetToken = rawToken;
        }
      }

      res.json({
        message:
          'If an account exists for that email, password reset instructions have been sent.',
        ...(devResetToken ? { devResetToken } : {}),
      });
    } catch (err) {
      console.error('Forgot password error:', err);
      res.status(500).json({ error: 'Unable to process password reset request.' });
    }
  },
);

// POST /api/auth/reset-password
router.post(
  '/reset-password',
  authRateLimiter,
  validateBody(resetPasswordSchema),
  async (req, res) => {
    try {
      const { token, newPassword } = req.body as z.infer<typeof resetPasswordSchema>;
      const tokenHash = hashToken(token);

      const user = await prisma.user.findFirst({
        where: {
          resetTokenHash: tokenHash,
          resetTokenExpiresAt: { gt: new Date() },
          isActive: true,
        },
        select: { id: true, emailVerifiedAt: true },
      });

      if (!user) {
        res.status(400).json({ error: 'Reset token is invalid or has expired.' });
        return;
      }

      const passwordHash = await bcrypt.hash(newPassword, 12);
      await prisma.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          resetTokenHash: null,
          resetTokenExpiresAt: null,
          emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
          tokenVersion: { increment: 1 },
        },
      });

      clearAuthCookie(res);
      res.json({ message: 'Password reset successful. Please log in with your new password.' });
    } catch (err) {
      console.error('Reset password error:', err);
      res.status(500).json({ error: 'Unable to reset password.' });
    }
  },
);

// GET /api/auth/google/config (public capability check, never exposes secrets)
router.get('/google/config', (_req, res) => {
  res.json({
    configured: isGoogleAuthConfigured(),
    ...(isGoogleAuthConfigured() ? { clientId: env.googleClientId } : {}),
  });
});

// GET /api/auth/google (initiates OAuth 2.0 Authorization Code flow)
router.get('/google', (req, res) => {
  const popup = req.query.popup === '1' || req.query.popup === 'true';
  const redirect = sanitizeRedirectPath(req.query.redirect, '/');
  const frontendUrl = getSafeFrontendUrl();

  if (!isGoogleAuthConfigured()) {
    const errMsg = encodeURIComponent(
      'Google Sign-In is not configured yet. Please sign in with email and password.',
    );
    if (popup) {
      res.redirect(`${frontendUrl}/auth/google/callback?status=error&error=${errMsg}`);
    } else {
      res.redirect(`${frontendUrl}/login?googleError=${errMsg}`);
    }
    return;
  }

  const { nonce, signedState } = createGoogleOAuthStateToken({ redirect, popup });
  res.cookie(GOOGLE_OAUTH_STATE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.isProd,
    maxAge: 10 * 60 * 1000,
    path: '/',
  });

  const authorizeUrl = buildGoogleOAuthAuthorizeUrl(signedState);
  res.redirect(authorizeUrl);
});

// GET /api/auth/google/callback
router.get('/google/callback', async (req, res) => {
  const frontendUrl = getSafeFrontendUrl();
  const stateParam = typeof req.query.state === 'string' ? req.query.state : '';
  const stateCookie =
    typeof req.cookies?.[GOOGLE_OAUTH_STATE_COOKIE] === 'string'
      ? req.cookies[GOOGLE_OAUTH_STATE_COOKIE]
      : '';
  res.clearCookie(GOOGLE_OAUTH_STATE_COOKIE, { path: '/' });

  const stateMeta = verifyGoogleOAuthStateToken(stateParam, stateCookie);
  const popup = stateMeta?.popup ?? false;
  const redirect = stateMeta?.redirect ?? '/';

  const finishWithError = (message: string, cancelled = false) => {
    const encoded = encodeURIComponent(message);
    if (popup) {
      res.redirect(
        `${frontendUrl}/auth/google/callback?status=${cancelled ? 'cancelled' : 'error'}&error=${encoded}`,
      );
      return;
    }
    res.redirect(
      `${frontendUrl}/login?googleError=${cancelled ? 'cancelled' : encoded}`,
    );
  };

  if (typeof req.query.error === 'string' && req.query.error.length > 0) {
    const cancelled = req.query.error === 'access_denied';
    finishWithError(
      cancelled
        ? 'Google sign-in was cancelled.'
        : 'Google authentication could not be completed.',
      cancelled,
    );
    return;
  }

  if (!stateMeta) {
    finishWithError('Google sign-in session expired or failed security verification.');
    return;
  }

  const code = typeof req.query.code === 'string' ? req.query.code : '';
  if (!code) {
    finishWithError('Google authentication did not return an authorization code.');
    return;
  }

  try {
    const identity = await exchangeGoogleAuthCode(code);
    const resolved = await resolveGoogleCustomerSignIn(identity, redirect);

    if (resolved.status === 'error') {
      finishWithError(resolved.message);
      return;
    }

    if (resolved.status === 'link_required') {
      const qs = new URLSearchParams({
        status: 'link_required',
        linkToken: resolved.linkToken,
        email: resolved.email,
        hasPassword: resolved.hasPassword ? '1' : '0',
        redirect,
      });
      if (popup) {
        res.redirect(`${frontendUrl}/auth/google/callback?${qs.toString()}`);
      } else {
        res.redirect(`${frontendUrl}/login?mode=link-google&${qs.toString()}`);
      }
      return;
    }

    setAuthCookie(res, resolved.token);
    if (popup) {
      res.redirect(
        `${frontendUrl}/auth/google/callback?status=success&redirect=${encodeURIComponent(redirect)}`,
      );
    } else {
      res.redirect(`${frontendUrl}${redirect}`);
    }
  } catch (err) {
    console.error('Google OAuth callback error:', err);
    finishWithError('Invalid or expired Google authentication token. Please try again.');
  }
});

// POST /api/auth/google/verify-token (Backend ID token endpoint sharing exact same account/link guards)
router.post(
  '/google/verify-token',
  authRateLimiter,
  validateBody(verifyGoogleIdTokenSchema),
  async (req, res) => {
    try {
      const { idToken, redirect } = req.body as z.infer<typeof verifyGoogleIdTokenSchema>;
      if (!isGoogleAuthConfigured()) {
        res.status(503).json({ error: 'Google Sign-In is not configured.' });
        return;
      }

      const identity = await verifyGoogleIdToken(idToken);
      const resolved = await resolveGoogleCustomerSignIn(
        identity,
        sanitizeRedirectPath(redirect, '/'),
      );

      if (resolved.status === 'error') {
        res.status(resolved.statusCode).json({ error: resolved.message, code: resolved.code });
        return;
      }
      if (resolved.status === 'link_required') {
        res.status(409).json({
          code: 'ACCOUNT_LINK_REQUIRED',
          error:
            'An account already exists for this email address. Verify account ownership to link Google Sign-In.',
          email: resolved.email,
          hasPassword: resolved.hasPassword,
          linkToken: resolved.linkToken,
        });
        return;
      }

      setAuthCookie(res, resolved.token);
      res.json({
        user: resolved.user,
        token: resolved.token,
        isNewUser: resolved.isNewUser,
      });
    } catch (err) {
      console.error('Google verify-token error:', err);
      res.status(401).json({ error: 'Invalid or expired Google identity token.' });
    }
  },
);

// POST /api/auth/google/link-confirm (Confirm ownership of existing account via password before linking googleId)
router.post(
  '/google/link-confirm',
  authRateLimiter,
  validateBody(linkGoogleConfirmSchema),
  async (req, res) => {
    try {
      const { linkToken, password } = req.body as z.infer<typeof linkGoogleConfirmSchema>;
      const pending = verifyGoogleLinkToken(linkToken);
      if (!pending) {
        res.status(400).json({ error: 'Google account link session expired. Please try again.' });
        return;
      }

      const user = await prisma.user.findUnique({
        where: { id: pending.userId },
        select: {
          id: true,
          fullName: true,
          email: true,
          phone: true,
          googleId: true,
          passwordHash: true,
          emailVerifiedAt: true,
          tokenVersion: true,
          isActive: true,
        },
      });

      if (!user || !user.isActive || user.email?.toLowerCase() !== pending.email.toLowerCase()) {
        res.status(404).json({ error: 'Customer account not found.' });
        return;
      }

      if (user.googleId && user.googleId !== pending.googleSub) {
        res.status(409).json({
          error: 'This customer account is already linked to a different Google profile.',
        });
        return;
      }

      if (!user.passwordHash) {
        res.status(400).json({
          error:
            'This account does not have a password configured. Request a linking verification email instead.',
          code: 'PASSWORD_NOT_SET',
        });
        return;
      }

      const passwordValid = await bcrypt.compare(password, user.passwordHash);
      if (!passwordValid) {
        res.status(401).json({ error: 'Incorrect password. Account ownership could not be verified.' });
        return;
      }

      const existingGoogleOwner = await prisma.user.findUnique({
        where: { googleId: pending.googleSub },
        select: { id: true },
      });
      if (existingGoogleOwner && existingGoogleOwner.id !== user.id) {
        res.status(409).json({
          error: 'This Google account is already linked to another customer profile.',
        });
        return;
      }

      const updated = await prisma.user.update({
        where: { id: user.id },
        data: {
          googleId: pending.googleSub,
          emailVerifiedAt: user.emailVerifiedAt ?? new Date(),
        },
        select: {
          id: true,
          fullName: true,
          email: true,
          phone: true,
          googleId: true,
          passwordHash: true,
          emailVerifiedAt: true,
          tokenVersion: true,
        },
      });

      const token = signCustomerToken(updated.id, updated.tokenVersion);
      setAuthCookie(res, token);

      res.json({
        message: 'Google Sign-In securely linked to your existing account.',
        user: {
          id: updated.id,
          fullName: updated.fullName,
          email: updated.email,
          phone: updated.phone,
          emailVerified: Boolean(updated.emailVerifiedAt),
          hasPassword: Boolean(updated.passwordHash),
          googleLinked: Boolean(updated.googleId),
        },
        token,
        redirect: pending.redirect,
      });
    } catch (err) {
      console.error('Google link-confirm error:', err);
      res.status(500).json({ error: 'Unable to link Google account.' });
    }
  },
);

// POST /api/auth/google/link-email (Send one-time verification email link to prove ownership of existing account)
router.post(
  '/google/link-email',
  authRateLimiter,
  validateBody(linkGoogleEmailRequestSchema),
  async (req, res) => {
    try {
      const { linkToken } = req.body as z.infer<typeof linkGoogleEmailRequestSchema>;
      const pending = verifyGoogleLinkToken(linkToken);
      if (!pending) {
        res.status(400).json({ error: 'Google account link session expired. Please try again.' });
        return;
      }

      const user = await prisma.user.findUnique({
        where: { id: pending.userId },
        select: { id: true, email: true, fullName: true, isActive: true },
      });
      if (!user || !user.isActive || !user.email) {
        res.status(404).json({ error: 'Customer account not found.' });
        return;
      }

      const emailLinkToken = createGoogleEmailLinkToken({
        userId: user.id,
        googleSub: pending.googleSub,
        email: user.email,
      });
      const verifyUrl = `${getSafeFrontendUrl()}/login?mode=verify-google-link&token=${encodeURIComponent(emailLinkToken)}`;

      await notifyGoogleLinkVerification({
        userId: user.id,
        email: user.email,
        fullName: user.fullName,
        verifyUrl,
      }).catch((err) => {
        console.error('Google link verification email error:', err);
      });

      const exposeDevToken = shouldExposeTestToken();
      res.json({
        message: `Verification link sent to ${user.email}. Open it to finish linking Google Sign-In.`,
        ...(exposeDevToken ? { devEmailLinkToken: emailLinkToken } : {}),
      });
    } catch (err) {
      console.error('Google link-email error:', err);
      res.status(500).json({ error: 'Unable to send verification link.' });
    }
  },
);

// POST /api/auth/google/link-verify-email
router.post(
  '/google/link-verify-email',
  authRateLimiter,
  validateBody(linkGoogleEmailVerifySchema),
  async (req, res) => {
    try {
      const { token } = req.body as z.infer<typeof linkGoogleEmailVerifySchema>;
      const verified = verifyGoogleEmailLinkToken(token);
      if (!verified) {
        res.status(400).json({ error: 'Account linking link is invalid or has expired.' });
        return;
      }

      const targetUser = await prisma.user.findUnique({
        where: { id: verified.userId },
        select: {
          id: true,
          email: true,
          googleId: true,
          emailVerifiedAt: true,
          isActive: true,
        },
      });
      if (!targetUser) {
        res.status(404).json({ error: 'Customer account not found.' });
        return;
      }
      if (!targetUser.isActive) {
        res.status(403).json({ error: 'This customer account is deactivated.' });
        return;
      }
      if (
        !targetUser.email ||
        targetUser.email.toLowerCase() !== verified.email.toLowerCase()
      ) {
        res.status(400).json({
          error: 'Account email does not match the verification link.',
        });
        return;
      }
      if (targetUser.googleId && targetUser.googleId !== verified.googleSub) {
        res.status(409).json({
          error: 'This customer profile is already linked to a different Google account.',
        });
        return;
      }

      const existingGoogleOwner = await prisma.user.findUnique({
        where: { googleId: verified.googleSub },
        select: { id: true },
      });
      if (existingGoogleOwner && existingGoogleOwner.id !== targetUser.id) {
        res.status(409).json({
          error: 'This Google account is already linked to another customer profile.',
        });
        return;
      }

      const updated = await prisma.user.update({
        where: { id: targetUser.id },
        data: {
          googleId: verified.googleSub,
          emailVerifiedAt: targetUser.emailVerifiedAt ?? new Date(),
        },
        select: {
          id: true,
          fullName: true,
          email: true,
          phone: true,
          googleId: true,
          passwordHash: true,
          emailVerifiedAt: true,
          tokenVersion: true,
        },
      });

      const authJwt = signCustomerToken(updated.id, updated.tokenVersion);
      setAuthCookie(res, authJwt);

      res.json({
        message: 'Google Sign-In verified and linked to your account.',
        user: {
          id: updated.id,
          fullName: updated.fullName,
          email: updated.email,
          phone: updated.phone,
          emailVerified: Boolean(updated.emailVerifiedAt),
          hasPassword: Boolean(updated.passwordHash),
          googleLinked: Boolean(updated.googleId),
        },
        token: authJwt,
      });
    } catch (err) {
      console.error('Google link-verify-email error:', err);
      res.status(500).json({ error: 'Unable to verify Google account link.' });
    }
  },
);

export default router;
