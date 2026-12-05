import crypto from 'crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { env, isSmsConfigured, isWhatsAppConfigured } from '../config/env';
import {
  CUSTOMER_COOKIE_NAME,
  optionalCustomerAuth,
  requireCustomerAuth,
  signCustomerToken,
} from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { authRateLimiter } from '../middleware/rateLimit';
import { sendOtpSms } from '../services/smsService';
import { sendTemplateMessage } from '../services/whatsappService';

const router = Router();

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

const requestOtpSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number'),
});

const verifyOtpSchema = z.object({
  phone: z
    .string()
    .trim()
    .regex(/^[6-9]\d{9}$/, 'Enter a valid 10-digit Indian mobile number'),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit OTP sent to your phone'),
  fullName: z.string().trim().min(2).max(100).optional(),
});

function hashOtpCode(phone: string, code: string): string {
  return crypto.createHmac('sha256', env.jwtSecret).update(`${phone}:${code}`).digest('hex');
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

function hashResetToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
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

    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
        data: {
          fullName,
          email,
          phone: cleanPhone,
          passwordHash,
        },
        select: {
          id: true,
          fullName: true,
          email: true,
          phone: true,
          tokenVersion: true,
          createdAt: true,
        },
      });
      await tx.cart.create({ data: { userId: created.id } });
      return created;
    });

    const token = signCustomerToken(user.id, user.tokenVersion);
    setAuthCookie(res, token);

    res.status(201).json({
      user: {
        id: user.id,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        createdAt: user.createdAt,
      },
      token,
    });
  } catch (err) {
    console.error('Register error:', err);
    res.status(500).json({ error: 'Unable to register customer account.' });
  }
});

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
        passwordHash: true,
        tokenVersion: true,
        isActive: true,
      },
    });

    if (!user || !user.isActive) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    if (!user.passwordHash) {
      res.status(401).json({ error: 'Please sign in using your mobile number and OTP.' });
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
    res.clearCookie(CUSTOMER_COOKIE_NAME, { path: '/' });
    res.json({ message: 'Logged out successfully.' });
  } catch {
    res.clearCookie(CUSTOMER_COOKIE_NAME, { path: '/' });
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
        select: { id: true, isActive: true },
      });

      let devResetToken: string | undefined;

      if (user && user.isActive) {
        const rawToken = crypto.randomBytes(32).toString('hex');
        const tokenHash = hashResetToken(rawToken);
        const expiresAt = new Date(Date.now() + 30 * 60 * 1000);

        await prisma.user.update({
          where: { id: user.id },
          data: {
            resetTokenHash: tokenHash,
            resetTokenExpiresAt: expiresAt,
          },
        });

        if (!env.isProd) {
          devResetToken = rawToken;
        }
      }

      res.json({
        message:
          'If an account exists for that email, password reset instructions have been issued.',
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
      const tokenHash = hashResetToken(token);

      const user = await prisma.user.findFirst({
        where: {
          resetTokenHash: tokenHash,
          resetTokenExpiresAt: { gt: new Date() },
          isActive: true,
        },
        select: { id: true },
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
          tokenVersion: { increment: 1 },
        },
      });

      res.clearCookie(CUSTOMER_COOKIE_NAME, { path: '/' });
      res.json({ message: 'Password reset successful. Please log in with your new password.' });
    } catch (err) {
      console.error('Reset password error:', err);
      res.status(500).json({ error: 'Unable to reset password.' });
    }
  },
);

// POST /api/auth/otp/request
router.post(
  '/otp/request',
  authRateLimiter,
  validateBody(requestOtpSchema),
  async (req, res) => {
    try {
      const { phone } = req.body as z.infer<typeof requestOtpSchema>;

      const existingUser = await prisma.user.findUnique({
        where: { phone },
        select: { id: true, fullName: true, isActive: true },
      });

      if (existingUser && !existingUser.isActive) {
        res.status(403).json({ error: 'This customer account is deactivated.' });
        return;
      }

      const otp = String(crypto.randomInt(100000, 1000000));
      const codeHash = hashOtpCode(phone, otp);
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

      await prisma.$transaction(async (tx) => {
        await tx.phoneOtp.updateMany({
          where: { phone, verified: false },
          data: { verified: true },
        });
        await tx.phoneOtp.create({
          data: { phone, codeHash, expiresAt },
        });
      });

      let deliveryChannel: 'SMS' | 'WHATSAPP' | 'DEV_PREVIEW' = 'DEV_PREVIEW';
      if (isSmsConfigured()) {
        const smsRes = await sendOtpSms(phone, otp);
        if (smsRes.ok) {
          deliveryChannel = 'SMS';
        } else {
          console.error('SMS OTP dispatch failed:', smsRes.error);
          if (env.isProd && !isWhatsAppConfigured()) {
            res.status(502).json({ error: 'Unable to send OTP SMS right now. Please try again.' });
            return;
          }
        }
      }

      if (deliveryChannel === 'DEV_PREVIEW' && isWhatsAppConfigured()) {
        const waRes = await sendTemplateMessage({
          recipientRole: 'CUSTOMER',
          recipientPhone: phone,
          eventType: 'LOGIN_OTP',
          templateName: process.env.WHATSAPP_OTP_TEMPLATE_NAME?.trim() || 'login_otp_customer',
          placeholders: {
            otpCode: otp,
          },
        }).catch(() => null);
        if (waRes?.log?.status === 'SENT') {
          deliveryChannel = 'WHATSAPP';
        }
      }

      const exposeDevOtp = !env.isProd && deliveryChannel === 'DEV_PREVIEW';

      res.json({
        message:
          deliveryChannel === 'SMS'
            ? `A 6-digit OTP has been sent via SMS to +91 ${phone}.`
            : deliveryChannel === 'WHATSAPP'
              ? `A 6-digit OTP has been sent via WhatsApp to +91 ${phone}.`
              : `OTP generated for +91 ${phone} (valid for 10 minutes).`,
        isExistingUser: Boolean(existingUser),
        expiresInSeconds: 600,
        deliveryChannel,
        ...(exposeDevOtp ? { devOtp: otp } : {}),
      });
    } catch (err) {
      console.error('OTP request error:', err);
      res.status(500).json({ error: 'Unable to send OTP right now.' });
    }
  },
);

// POST /api/auth/otp/verify
router.post(
  '/otp/verify',
  authRateLimiter,
  validateBody(verifyOtpSchema),
  async (req, res) => {
    try {
      const { phone, otp, fullName } = req.body as z.infer<typeof verifyOtpSchema>;

      const challenge = await prisma.phoneOtp.findFirst({
        where: {
          phone,
          verified: false,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
      });

      if (!challenge) {
        res.status(401).json({ error: 'OTP has expired or was not requested. Please request a new OTP.' });
        return;
      }

      if (challenge.attempts >= 5) {
        res.status(429).json({ error: 'Too many invalid OTP attempts. Please request a new OTP.' });
        return;
      }

      const providedHash = hashOtpCode(phone, otp);
      const a = Buffer.from(providedHash, 'utf8');
      const b = Buffer.from(challenge.codeHash, 'utf8');
      const matches = a.length === b.length && crypto.timingSafeEqual(a, b);

      if (!matches) {
        await prisma.phoneOtp.update({
          where: { id: challenge.id },
          data: { attempts: { increment: 1 } },
        });
        res.status(401).json({ error: 'Invalid 6-digit OTP.' });
        return;
      }

      const result = await prisma.$transaction(async (tx) => {
        await tx.phoneOtp.update({
          where: { id: challenge.id },
          data: { verified: true },
        });

        let user = await tx.user.findUnique({
          where: { phone },
          select: {
            id: true,
            fullName: true,
            email: true,
            phone: true,
            tokenVersion: true,
            isActive: true,
            createdAt: true,
          },
        });

        let isNewUser = false;
        if (!user) {
          isNewUser = true;
          const displayName =
            fullName && fullName.trim().length >= 2
              ? fullName.trim()
              : `Athlete ${phone.slice(-4)}`;
          user = await tx.user.create({
            data: {
              fullName: displayName,
              phone,
              email: null,
              passwordHash: null,
            },
            select: {
              id: true,
              fullName: true,
              email: true,
              phone: true,
              tokenVersion: true,
              isActive: true,
              createdAt: true,
            },
          });
          await tx.cart.create({ data: { userId: user.id } });
        }

        return { user, isNewUser };
      });

      if (!result.user.isActive) {
        res.status(403).json({ error: 'This customer account is deactivated.' });
        return;
      }

      const token = signCustomerToken(result.user.id, result.user.tokenVersion);
      setAuthCookie(res, token);

      res.json({
        user: {
          id: result.user.id,
          fullName: result.user.fullName,
          email: result.user.email,
          phone: result.user.phone,
          createdAt: result.user.createdAt,
        },
        token,
        isNewUser: result.isNewUser,
      });
    } catch (err) {
      console.error('OTP verify error:', err);
      res.status(500).json({ error: 'Unable to verify OTP.' });
    }
  },
);

export default router;
