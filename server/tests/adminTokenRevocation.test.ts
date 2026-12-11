import bcrypt from 'bcryptjs';
import cookieParser from 'cookie-parser';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface StoredAdminRow {
  id: string;
  email: string;
  fullName: string;
  passwordHash: string;
  role: 'SUPER_ADMIN' | 'ADMIN' | 'DELIVERY_STAFF';
  tokenVersion: number;
  isActive: boolean;
}

interface StoredRevokedTokenRow {
  tokenKey: string;
  adminId: string;
  expiresAt: Date;
  revokedAt: Date;
}

// Simulated shared Neon PostgreSQL tables surviving across Express app instances & module reloads
const sharedDb = vi.hoisted(() => ({
  admins: new Map<string, StoredAdminRow>(),
  revokedTokens: new Map<string, StoredRevokedTokenRow>(),
  failRevocationLookup: false,
  failAdminLookup: false,
}));

vi.mock('../src/lib/prisma', () => ({
  prisma: {
    adminUser: {
      findUnique: vi.fn(async (args: { where: { id?: string; email?: string } }) => {
        if (sharedDb.failAdminLookup) {
          throw new Error('Simulated PostgreSQL connection failure');
        }
        if (args.where.id) {
          return sharedDb.admins.get(args.where.id) ?? null;
        }
        if (args.where.email) {
          for (const admin of sharedDb.admins.values()) {
            if (admin.email === args.where.email) return admin;
          }
        }
        return null;
      }),
      update: vi.fn(
        async (args: {
          where: { id: string };
          data: { tokenVersion?: { increment: number } };
        }) => {
          const existing = sharedDb.admins.get(args.where.id);
          if (!existing) throw new Error('Admin not found');
          const next = {
            ...existing,
            tokenVersion: existing.tokenVersion + (args.data.tokenVersion?.increment ?? 0),
          };
          sharedDb.admins.set(existing.id, next);
          return { tokenVersion: next.tokenVersion };
        },
      ),
    },
    revokedAdminToken: {
      upsert: vi.fn(
        async (args: {
          where: { tokenKey: string };
          update: { adminId: string; expiresAt: Date; revokedAt: Date };
          create: { tokenKey: string; adminId: string; expiresAt: Date; revokedAt: Date };
        }) => {
          const record: StoredRevokedTokenRow = {
            tokenKey: args.create.tokenKey,
            adminId: args.create.adminId,
            expiresAt: args.create.expiresAt,
            revokedAt: args.create.revokedAt,
          };
          sharedDb.revokedTokens.set(record.tokenKey, record);
          return record;
        },
      ),
      findFirst: vi.fn(
        async (args: {
          where: { tokenKey: { in: string[] }; expiresAt: { gt: Date } };
        }) => {
          if (sharedDb.failRevocationLookup) {
            throw new Error('Simulated PostgreSQL read timeout');
          }
          for (const key of args.where.tokenKey.in) {
            const row = sharedDb.revokedTokens.get(key);
            if (row && row.expiresAt > args.where.expiresAt.gt) {
              return { tokenKey: row.tokenKey };
            }
          }
          return null;
        },
      ),
      deleteMany: vi.fn(
        async (args: { where: { expiresAt: { lte: Date } } }) => {
          let count = 0;
          for (const [key, row] of sharedDb.revokedTokens.entries()) {
            if (row.expiresAt <= args.where.expiresAt.lte) {
              sharedDb.revokedTokens.delete(key);
              count += 1;
            }
          }
          return { count };
        },
      ),
    },
  },
}));

import { prisma } from '../src/lib/prisma';
import {
  cleanupExpiredRevokedAdminTokens,
  requireAdminAuth,
  revokeAdminToken,
  signAdminToken,
} from '../src/middleware/auth';
import adminAuthRouter from '../src/routes/adminAuth';

function buildServerInstance() {
  const instance = express();
  instance.use(express.json());
  instance.use(cookieParser());
  instance.use('/api/admin/auth', adminAuthRouter);
  instance.get(
    '/api/admin/protected-resource',
    requireAdminAuth(['SUPER_ADMIN', 'ADMIN']),
    (req, res) => {
      res.json({ ok: true, adminId: req.admin!.id, role: req.admin!.role });
    },
  );
  return instance;
}

describe('Persistent Admin Token Revocation (PostgreSQL Mocked)', () => {
  const adminPassword = 'StrongAdminPassword!123';
  const adminId = 'admin-persistent-1';

  beforeEach(async () => {
    vi.clearAllMocks();
    sharedDb.admins.clear();
    sharedDb.revokedTokens.clear();
    sharedDb.failRevocationLookup = false;
    sharedDb.failAdminLookup = false;

    const hash = await bcrypt.hash(adminPassword, 4);
    sharedDb.admins.set(adminId, {
      id: adminId,
      email: 'owner@yuva360.in',
      fullName: 'Yuva360 Owner',
      passwordHash: hash,
      role: 'ADMIN',
      tokenVersion: 0,
      isActive: true,
    });
  });

  afterEach(() => {
    sharedDb.failRevocationLookup = false;
    sharedDb.failAdminLookup = false;
  });

  it('1 & 2. Admin login issues a valid token that accesses protected admin routes', async () => {
    const appInstance = buildServerInstance();
    const loginRes = await request(appInstance).post('/api/admin/auth/login').send({
      email: 'owner@yuva360.in',
      password: adminPassword,
    });

    expect(loginRes.status).toBe(200);
    expect(typeof loginRes.body.token).toBe('string');

    const protectedRes = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${loginRes.body.token}`);

    expect(protectedRes.status).toBe(200);
    expect(protectedRes.body).toEqual({ ok: true, adminId, role: 'ADMIN' });
  });

  it('3, 4 & 5. Logout persists revocation and rejects both cookie and Bearer token replay without storing raw JWTs', async () => {
    const appInstance = buildServerInstance();
    const loginRes = await request(appInstance).post('/api/admin/auth/login').send({
      email: 'owner@yuva360.in',
      password: adminPassword,
    });
    const token = loginRes.body.token as string;
    const rawCookieHeader = loginRes.headers['set-cookie']?.[0] ?? '';

    const logoutRes = await request(appInstance)
      .post('/api/admin/auth/logout')
      .set('Cookie', rawCookieHeader);
    expect(logoutRes.status).toBe(200);

    // Ensure raw JWT is never stored in RevokedAdminToken table
    expect(sharedDb.revokedTokens.size).toBe(1);
    const storedKey = Array.from(sharedDb.revokedTokens.keys())[0];
    expect(storedKey).toMatch(/^jti:[a-f0-9]{64}$/);
    expect(storedKey).not.toContain(token);
    for (const row of sharedDb.revokedTokens.values()) {
      expect(JSON.stringify(row)).not.toContain(token);
    }

    const cookieReplay = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Cookie', [`apex_admin_token=${token}`]);
    expect(cookieReplay.status).toBe(401);

    const bearerReplay = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${token}`);
    expect(bearerReplay.status).toBe(401);
  });

  it('6 & 7. Revoked token stays rejected across simulated server restart (fresh module import) and second app instance', async () => {
    const instanceA = buildServerInstance();
    const instanceB = buildServerInstance();

    const loginRes = await request(instanceA).post('/api/admin/auth/login').send({
      email: 'owner@yuva360.in',
      password: adminPassword,
    });
    const token = loginRes.body.token as string;

    // Logout on Instance A
    const logoutRes = await request(instanceA)
      .post('/api/admin/auth/logout')
      .set('Authorization', `Bearer ${token}`);
    expect(logoutRes.status).toBe(200);

    // Request reaches Instance B immediately -> rejected
    const instanceBCheck = await request(instanceB)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${token}`);
    expect(instanceBCheck.status).toBe(401);

    // Simulate process restart by resetting Node module cache and constructing fresh Express instance
    vi.resetModules();
    const { requireAdminAuth: freshRequireAdminAuth } = await import('../src/middleware/auth');
    const restartedInstance = express();
    restartedInstance.use(cookieParser());
    restartedInstance.get(
      '/api/admin/restarted-check',
      freshRequireAdminAuth(['ADMIN']),
      (_req, res) => {
        res.json({ ok: true });
      },
    );

    const afterRestartCheck = await request(restartedInstance)
      .get('/api/admin/restarted-check')
      .set('Authorization', `Bearer ${token}`);
    expect(afterRestartCheck.status).toBe(401);
  });

  it('8. Expired revocation records are ignored on lookup and cleaned up safely', async () => {
    const pastExpiry = new Date(Date.now() - 60_000);
    sharedDb.revokedTokens.set('jti:expired-record-hash', {
      tokenKey: 'jti:expired-record-hash',
      adminId,
      expiresAt: pastExpiry,
      revokedAt: new Date(Date.now() - 120_000),
    });

    const activeToken = signAdminToken(adminId, 'ADMIN', 0);
    const appInstance = buildServerInstance();

    // Valid token succeeds despite expired rows existing
    const meRes = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${activeToken}`);
    expect(meRes.status).toBe(200);

    // Cleanup removes expired row while preserving unexpired revocations
    const freshOtherToken = signAdminToken(adminId, 'ADMIN', 0);
    await revokeAdminToken(freshOtherToken);
    expect(sharedDb.revokedTokens.size).toBe(1); // cleanup ran during revokeAdminToken

    // Re-add an expired entry and verify explicit cleanup helper deletes only expired entries
    sharedDb.revokedTokens.set('jti:expired-2', {
      tokenKey: 'jti:expired-2',
      adminId,
      expiresAt: pastExpiry,
      revokedAt: pastExpiry,
    });
    const deletedCount = await cleanupExpiredRevokedAdminTokens();
    expect(deletedCount).toBe(1);
    expect(sharedDb.revokedTokens.has('jti:expired-2')).toBe(false);
    expect(sharedDb.revokedTokens.size).toBe(1);
  });

  it('9. Individual-session logout revokes only the logged-out session and keeps other active sessions valid', async () => {
    const appInstance = buildServerInstance();

    const loginSession1 = await request(appInstance).post('/api/admin/auth/login').send({
      email: 'owner@yuva360.in',
      password: adminPassword,
    });
    const loginSession2 = await request(appInstance).post('/api/admin/auth/login').send({
      email: 'owner@yuva360.in',
      password: adminPassword,
    });

    const token1 = loginSession1.body.token as string;
    const token2 = loginSession2.body.token as string;
    expect(token1).not.toBe(token2);

    // Log out session 1 only
    const logout1 = await request(appInstance)
      .post('/api/admin/auth/logout')
      .set('Authorization', `Bearer ${token1}`);
    expect(logout1.status).toBe(200);

    // Session 1 rejected, Session 2 stays valid
    const check1 = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${token1}`);
    const check2 = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${token2}`);
    expect(check1.status).toBe(401);
    expect(check2.status).toBe(200);
  });

  it('supports global session invalidation via AdminUser.tokenVersion (/logout-all)', async () => {
    const appInstance = buildServerInstance();

    const loginA = await request(appInstance).post('/api/admin/auth/login').send({
      email: 'owner@yuva360.in',
      password: adminPassword,
    });
    const loginB = await request(appInstance).post('/api/admin/auth/login').send({
      email: 'owner@yuva360.in',
      password: adminPassword,
    });

    const logoutAllRes = await request(appInstance)
      .post('/api/admin/auth/logout-all')
      .set('Authorization', `Bearer ${loginA.body.token}`);
    expect(logoutAllRes.status).toBe(200);
    expect(sharedDb.admins.get(adminId)?.tokenVersion).toBe(1);

    // Both old sessions rejected
    const checkA = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${loginA.body.token}`);
    const checkB = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${loginB.body.token}`);
    expect(checkA.status).toBe(401);
    expect(checkB.status).toBe(401);

    // New login issues token with tokenVersion=1 and works cleanly
    const loginNew = await request(appInstance).post('/api/admin/auth/login').send({
      email: 'owner@yuva360.in',
      password: adminPassword,
    });
    const checkNew = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${loginNew.body.token}`);
    expect(checkNew.status).toBe(200);
  });

  it('10. Preserves role and isActive checks and fails closed on database errors', async () => {
    const appInstance = buildServerInstance();
    const token = signAdminToken(adminId, 'ADMIN', 0);

    // Verify Prisma queries use findFirst (with tokenKey + expiresAt) rather than invalid findUnique filter
    const okRes = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${token}`);
    expect(okRes.status).toBe(200);
    expect(prisma.revokedAdminToken.findFirst).toHaveBeenCalledTimes(1);

    // Deactivated admin account -> 403
    sharedDb.admins.get(adminId)!.isActive = false;
    const disabledRes = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${token}`);
    expect(disabledRes.status).toBe(403);

    // Role downgraded in DB -> 403
    sharedDb.admins.get(adminId)!.isActive = true;
    sharedDb.admins.get(adminId)!.role = 'DELIVERY_STAFF';
    const roleChangedRes = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${token}`);
    expect(roleChangedRes.status).toBe(403);

    // Restore valid admin, then simulate DB outage during revocation lookup -> fail closed 503
    sharedDb.admins.get(adminId)!.role = 'ADMIN';
    sharedDb.failRevocationLookup = true;
    const dbErrorRes = await request(appInstance)
      .get('/api/admin/protected-resource')
      .set('Authorization', `Bearer ${token}`);
    expect(dbErrorRes.status).toBe(503);
  });
});
