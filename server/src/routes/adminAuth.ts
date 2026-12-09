import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { env } from '../config/env';
import {
  ADMIN_COOKIE_NAME,
  requireAdminAuth,
  signAdminToken,
} from '../middleware/auth';
import { validateBody } from '../middleware/validate';
import { authRateLimiter } from '../middleware/rateLimit';

const router = Router();

const adminLoginSchema = z.object({
  email: z.string().trim().toLowerCase().email('Valid email is required'),
  password: z.string().min(1, 'Password is required'),
});

// POST /api/admin/auth/login (No public admin registration endpoint!)
router.post('/login', authRateLimiter, validateBody(adminLoginSchema), async (req, res) => {
  try {
    const { email, password } = req.body as z.infer<typeof adminLoginSchema>;
    const admin = await prisma.adminUser.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        fullName: true,
        passwordHash: true,
        role: true,
        isActive: true,
      },
    });

    if (
      !admin ||
      !admin.isActive ||
      !['SUPER_ADMIN', 'ADMIN', 'DELIVERY_STAFF'].includes(admin.role)
    ) {
      res.status(401).json({ error: 'Invalid administrator credentials.' });
      return;
    }

    const ok = await bcrypt.compare(password, admin.passwordHash);
    if (!ok) {
      res.status(401).json({ error: 'Invalid administrator credentials.' });
      return;
    }

    const token = signAdminToken(admin.id, admin.role);
    res.cookie(ADMIN_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      secure: env.isProd,
      maxAge: 12 * 60 * 60 * 1000,
      path: '/',
    });

    res.json({
      admin: {
        id: admin.id,
        email: admin.email,
        fullName: admin.fullName,
        role: admin.role,
      },
      token,
    });
  } catch (err) {
    console.error('Admin login error:', err);
    res.status(500).json({ error: 'Unable to authenticate administrator.' });
  }
});

// POST /api/admin/auth/logout
router.post('/logout', (_req, res) => {
  res.clearCookie(ADMIN_COOKIE_NAME, { path: '/' });
  res.json({ message: 'Admin logged out.' });
});

// GET /api/admin/auth/me
router.get(
  '/me',
  requireAdminAuth(['SUPER_ADMIN', 'ADMIN', 'DELIVERY_STAFF']),
  (req, res) => {
    res.json({ admin: req.admin });
  },
);

export default router;
