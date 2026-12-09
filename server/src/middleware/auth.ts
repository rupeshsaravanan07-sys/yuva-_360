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
}

export const CUSTOMER_COOKIE_NAME = 'apex_customer_token';
export const ADMIN_COOKIE_NAME = 'apex_admin_token';

function extractToken(req: Request, cookieName: string): string | null {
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

export function signAdminToken(adminId: string, role: string): string {
  return jwt.sign(
    { sub: adminId, kind: 'admin', role },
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

    try {
      const payload = jwt.verify(token, env.jwtSecret) as JwtPayload;
      if (payload.kind !== 'admin') {
        res.status(403).json({ error: 'Unauthorized: admin privileges required.' });
        return;
      }

      const admin = await prisma.adminUser.findUnique({
        where: { id: payload.sub },
        select: { id: true, email: true, fullName: true, role: true, isActive: true },
      });

      if (!admin || !admin.isActive) {
        res.status(403).json({ error: 'Admin account disabled or not found.' });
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
    } catch {
      res.status(401).json({ error: 'Invalid or expired admin token.' });
    }
  };
}
