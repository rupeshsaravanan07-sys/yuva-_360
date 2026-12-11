import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';

export interface AuthCustomer {
  id: string;
  email: string | null;
  fullName: string;
  phone: string | null;
  emailVerified: boolean;
  hasPassword: boolean;
  googleLinked: boolean;
  role: 'CUSTOMER';
}

export interface AuthAdmin {
  id: string;
  email: string;
  fullName: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'DELIVERY_STAFF';
}

declare global {
  namespace Express {
    interface Request {
      customer?: AuthCustomer;
      admin?: AuthAdmin;
    }
  }
}

interface JwtPayload {
  sub: string;
  kind: 'customer' | 'admin';
  tokenVersion?: number;
  role?: string;
  jti?: string;
  exp?: number;
}

export const CUSTOMER_COOKIE_NAME = 'apex_customer_token';
export const ADMIN_COOKIE_NAME = 'apex_admin_token';

export function extractAdminToken(req: Request): string | null {
  return extractToken(req, ADMIN_COOKIE_NAME);
}

export function hashAdminTokenKey(kind: 'jti' | 'tok', rawValue: string): string {
  return `${kind}:${crypto.createHash('sha256').update(rawValue).digest('hex')}`;
}

export async function cleanupExpiredRevokedAdminTokens(now = new Date()): Promise<number> {
  const result = await prisma.revokedAdminToken.deleteMany({
    where: { expiresAt: { lte: now } },
  });
  return result.count;
}

export async function revokeAdminToken(token: string | null | undefined): Promise<boolean> {
  if (!token) return false;
  let payload: JwtPayload;
  try {
    payload = jwt.verify(token, env.jwtSecret) as JwtPayload;
  } catch {
    return false;
  }
  if (payload.kind !== 'admin' || !payload.sub) return false;

  const now = new Date();
  const expiresAt = payload.exp ? new Date(payload.exp * 1000) : new Date(now.getTime() + 12 * 60 * 60 * 1000);
  if (expiresAt <= now) {
    return false;
  }

  const tokenKey = payload.jti
    ? hashAdminTokenKey('jti', payload.jti)
    : hashAdminTokenKey('tok', token);

  await prisma.revokedAdminToken.upsert({
    where: { tokenKey },
    update: {
      adminId: payload.sub,
      expiresAt,
      revokedAt: now,
    },
    create: {
      tokenKey,
      adminId: payload.sub,
      expiresAt,
      revokedAt: now,
    },
  });

  await cleanupExpiredRevokedAdminTokens(now).catch((err) => {
    console.warn('Expired admin token cleanup warning:', err);
  });

  return true;
}

export async function isAdminTokenRevoked(
  token: string,
  jti?: string,
  now = new Date(),
): Promise<boolean> {
  const candidateKeys = [
    ...(jti ? [hashAdminTokenKey('jti', jti)] : []),
    hashAdminTokenKey('tok', token),
  ];

  const revoked = await prisma.revokedAdminToken.findFirst({
    where: {
      tokenKey: { in: candidateKeys },
      expiresAt: { gt: now },
    },
    select: { tokenKey: true },
  });
  return Boolean(revoked);
}

export async function revokeAllAdminSessions(adminId: string): Promise<number> {
  const updated = await prisma.adminUser.update({
    where: { id: adminId },
    data: { tokenVersion: { increment: 1 } },
    select: { tokenVersion: true },
  });
  return updated.tokenVersion;
}

export function extractToken(req: Request, cookieName: string): string | null {
  const cookieToken = req.cookies?.[cookieName];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export function signCustomerToken(userId: string, tokenVersion: number): string {
  return jwt.sign(
    { sub: userId, kind: 'customer', tokenVersion },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'] },
  );
}

export function signAdminToken(
  adminId: string,
  role: string,
  tokenVersion = 0,
): string {
  return jwt.sign(
    { sub: adminId, kind: 'admin', role, tokenVersion, jti: crypto.randomUUID() },
    env.jwtSecret,
    { expiresIn: '12h' },
  );
}

export async function requireCustomerAuth(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractToken(req, CUSTOMER_COOKIE_NAME);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Please log in.' });
    return;
  }

  try {
    const payload = jwt.verify(token, env.jwtSecret) as JwtPayload;
    if (payload.kind !== 'customer') {
      res.status(403).json({ error: 'Customer account required.' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        fullName: true,
        phone: true,
        googleId: true,
        passwordHash: true,
        emailVerifiedAt: true,
        isActive: true,
        tokenVersion: true,
      },
    });

    if (!user || !user.isActive || user.tokenVersion !== payload.tokenVersion) {
      res.status(401).json({ error: 'Session expired or invalid. Please log in again.' });
      return;
    }

    req.customer = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      emailVerified: Boolean(user.emailVerifiedAt),
      hasPassword: Boolean(user.passwordHash),
      googleLinked: Boolean(user.googleId),
      role: 'CUSTOMER',
    };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

export async function optionalCustomerAuth(
  req: Request,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractToken(req, CUSTOMER_COOKIE_NAME);
  if (!token) {
    next();
    return;
  }

  try {
    const payload = jwt.verify(token, env.jwtSecret) as JwtPayload;
    if (payload.kind === 'customer') {
      const user = await prisma.user.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          email: true,
          fullName: true,
          phone: true,
          googleId: true,
          passwordHash: true,
          emailVerifiedAt: true,
          isActive: true,
          tokenVersion: true,
        },
      });
      if (user && user.isActive && user.tokenVersion === payload.tokenVersion) {
        req.customer = {
          id: user.id,
          email: user.email,
          fullName: user.fullName,
          phone: user.phone,
          emailVerified: Boolean(user.emailVerifiedAt),
          hasPassword: Boolean(user.passwordHash),
          googleLinked: Boolean(user.googleId),
          role: 'CUSTOMER',
        };
      }
    }
  } catch {
    // Ignore invalid optional token for public browse
  }
  next();
}

export function requireAdminAuth(
  allowedRoles: Array<'SUPER_ADMIN' | 'ADMIN' | 'DELIVERY_STAFF'> = ['SUPER_ADMIN', 'ADMIN'],
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const token = extractToken(req, ADMIN_COOKIE_NAME);
    if (!token) {
      res.status(401).json({ error: 'Administrator authentication required.' });
      return;
    }

    let payload: JwtPayload;
    try {
      payload = jwt.verify(token, env.jwtSecret) as JwtPayload;
    } catch {
      res.status(401).json({ error: 'Invalid or expired admin token.' });
      return;
    }

    if (payload.kind !== 'admin') {
      res.status(403).json({ error: 'Unauthorized: admin privileges required.' });
      return;
    }

    try {
      const admin = await prisma.adminUser.findUnique({
        where: { id: payload.sub },
        select: {
          id: true,
          email: true,
          fullName: true,
          role: true,
          tokenVersion: true,
          isActive: true,
        },
      });

      if (!admin || !admin.isActive) {
        res.status(403).json({ error: 'Admin account disabled or not found.' });
        return;
      }

      if (payload.role && payload.role !== admin.role) {
        res.status(403).json({ error: 'Administrator permissions changed. Please sign in again.' });
        return;
      }

      const payloadTokenVersion =
        typeof payload.tokenVersion === 'number' ? payload.tokenVersion : 0;
      if (payloadTokenVersion !== (admin.tokenVersion ?? 0)) {
        res.status(401).json({ error: 'Administrator session has been invalidated. Please sign in again.' });
        return;
      }

      if (await isAdminTokenRevoked(token, payload.jti)) {
        res.status(401).json({ error: 'Administrator session has been logged out. Please sign in again.' });
        return;
      }

      if (!allowedRoles.includes(admin.role as AuthAdmin['role'])) {
        res.status(403).json({ error: 'Insufficient role permissions.' });
        return;
      }

      req.admin = {
        id: admin.id,
        email: admin.email,
        fullName: admin.fullName,
        role: admin.role as AuthAdmin['role'],
      };
      next();
    } catch (err) {
      console.error('Admin session verification error:', err);
      res.status(503).json({ error: 'Unable to verify administrator session. Please try again.' });
    }
  };
}
