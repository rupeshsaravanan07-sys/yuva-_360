import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { prisma } from '../lib/prisma';
import { resolveRazorpayModeConfiguration } from '../config/razorpayConfig';

dotenv.config();

type CheckStatus = 'PASS' | 'WARN' | 'PENDING';

interface CheckItem {
  area: string;
  status: CheckStatus;
  detail: string;
}

async function runPreflight() {
  const results: CheckItem[] = [];
  const nodeEnv = process.env.NODE_ENV || 'development';
  const dbUrl = process.env.DATABASE_URL || '';
  const jwtSecret = process.env.JWT_SECRET || '';
  const frontendUrl = process.env.FRONTEND_URL || '';

  // 1. Database & Seeded Base Data
  try {
    await prisma.$queryRaw`SELECT 1`;
    const [categories, pins, admins, products] = await Promise.all([
      prisma.productCategory.count({ where: { isActive: true } }),
      prisma.deliveryPincodeRate.count({ where: { serviceable: true } }),
      prisma.adminUser.count({ where: { role: 'SUPER_ADMIN', isActive: true } }),
      prisma.product.count({ where: { isActive: true } }),
    ]);

    results.push({
      area: 'Database Connection',
      status: 'PASS',
      detail: `Connected (${dbUrl.startsWith('file:') ? 'SQLite' : 'PostgreSQL'})`,
    });
    results.push({
      area: 'Super Admin Account',
      status: admins > 0 ? 'PASS' : 'PENDING',
      detail:
        admins > 0
          ? `${admins} active SUPER_ADMIN account(s) configured`
          : 'No active SUPER_ADMIN account — run npm run admin:create',
    });
    results.push({
      area: 'Tamil Nadu PIN Rates & Categories',
      status: categories >= 8 && pins > 0 ? 'PASS' : 'WARN',
      detail: `${categories} active sports categories, ${pins} serviceable TN PIN codes`,
    });
    results.push({
      area: 'Product Catalogue',
      status: products > 0 ? 'PASS' : 'PENDING',
      detail:
        products > 0
          ? `${products} active product(s) published`
          : 'Catalogue empty — owner should upload product photos, prices & variants via Admin Portal',
    });
  } catch (err) {
    results.push({
      area: 'Database Connection',
      status: 'PENDING',
      detail: err instanceof Error ? err.message : 'Unable to connect to database',
    });
  }

  // 2. Security & Environment Hardening
  results.push({
    area: 'JWT Secret Strength',
    status:
      jwtSecret.length >= 32 && !jwtSecret.includes('replace-with') ? 'PASS' : 'WARN',
    detail: `Length ${jwtSecret.length} chars (use 64-char random secret in production)`,
  });

  results.push({
    area: 'HTTPS & Production Mode',
    status:
      nodeEnv === 'production' && frontendUrl.startsWith('https://') ? 'PASS' : 'PENDING',
    detail: `NODE_ENV=${nodeEnv}, FRONTEND_URL=${frontendUrl || '(unset)'}`,
  });

  // 3. Razorpay Credentials
  const rzpId = process.env.RAZORPAY_KEY_ID?.trim() || '';
  const rzpSecret = process.env.RAZORPAY_KEY_SECRET?.trim() || '';
  const rzpMode = process.env.RAZORPAY_MODE?.trim() || 'test';
  const rzpWebhookSecret =
    (rzpMode === 'live'
      ? process.env.RAZORPAY_LIVE_WEBHOOK_SECRET
      : process.env.RAZORPAY_TEST_WEBHOOK_SECRET)?.trim() ||
    process.env.RAZORPAY_WEBHOOK_SECRET?.trim() ||
    '';
  const rzpConfig = resolveRazorpayModeConfiguration(rzpMode, rzpId, rzpSecret);
  if (rzpConfig.configured && rzpWebhookSecret) {
    results.push({
      area: 'Razorpay Gateway',
      status: nodeEnv === 'production' && rzpConfig.mode === 'test' ? 'WARN' : 'PASS',
      detail: `Configured (${rzpConfig.mode?.toUpperCase()} mode)`,
    });
  } else {
    results.push({
      area: 'Razorpay Gateway',
      status: 'PENDING',
      detail:
        'Razorpay mode, API credentials, key prefix, or selected-mode webhook secret is invalid or missing.',
    });
  }

  // 4. Google OAuth & Resend Transactional Email Credentials
  const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim() || '';
  const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim() || '';
  results.push({
    area: 'Google Customer Sign-In (OAuth 2.0)',
    status: googleClientId && googleClientSecret ? 'PASS' : 'PENDING',
    detail:
      googleClientId && googleClientSecret
        ? 'Configured with GOOGLE_CLIENT_ID & GOOGLE_CLIENT_SECRET'
        : 'Missing GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET',
  });

  const resendApiKey = process.env.RESEND_API_KEY?.trim() || '';
  const resendFromEmail = process.env.RESEND_FROM_EMAIL?.trim() || '';
  const ownerEmail = process.env.BUSINESS_OWNER_EMAIL?.trim() || '';
  results.push({
    area: 'Resend Transactional Email',
    status: resendApiKey && resendFromEmail && ownerEmail ? 'PASS' : 'PENDING',
    detail:
      resendApiKey && resendFromEmail && ownerEmail
        ? `Configured sender ${resendFromEmail} & owner ${ownerEmail}`
        : 'Missing RESEND_API_KEY / RESEND_FROM_EMAIL / BUSINESS_OWNER_EMAIL credentials',
  });

  const cloudinaryCloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim() || '';
  const cloudinaryApiKey = process.env.CLOUDINARY_API_KEY?.trim() || '';
  const cloudinaryApiSecret = process.env.CLOUDINARY_API_SECRET?.trim() || '';
  const cloudinaryReady = Boolean(
    cloudinaryCloudName && cloudinaryApiKey && cloudinaryApiSecret,
  );
  results.push({
    area: 'Cloudinary Image Storage',
    status: cloudinaryReady ? 'PASS' : nodeEnv === 'production' ? 'PENDING' : 'WARN',
    detail: cloudinaryReady
      ? `Configured for cloud "${cloudinaryCloudName}"`
      : nodeEnv === 'production'
        ? 'Missing CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET'
        : 'Not configured; local disk fallback active for development only',
  });

  // 5. Return Policy & Build Artifacts
  const policy = await prisma.returnPolicy.findUnique({ where: { id: 'default' } }).catch(() => null);
  results.push({
    area: 'Return Policy Configuration',
    status:
      policy && policy.returnWindowDays !== null && policy.refundPercentage !== null
        ? 'PASS'
        : 'WARN',
    detail:
      policy && policy.returnWindowDays !== null
        ? `Window: ${policy.returnWindowDays}d, Refund: ${policy.refundPercentage ?? 'Manual'}%`
        : 'Default policy active; configure exact days & % via Admin -> Returns',
  });

  const hasDist = fs.existsSync(path.resolve(process.cwd(), 'dist', 'index.html'));
  const hasServerDist = fs.existsSync(path.resolve(process.cwd(), 'dist-server', 'index.js'));
  results.push({
    area: 'Compiled Build Artifacts',
    status: hasDist && hasServerDist ? 'PASS' : 'WARN',
    detail: `dist/: ${hasDist ? 'ready' : 'missing'}, dist-server/: ${hasServerDist ? 'ready' : 'missing'}`,
  });

  console.log('\n=== Yuva360 Sports Club — Phase 8 Production Preflight Check ===');
  for (const r of results) {
    console.log(`[${r.status.padEnd(7)}] ${r.area}: ${r.detail}`);
  }
  const pendingCount = results.filter((r) => r.status === 'PENDING').length;
  console.log(`\nSummary: ${results.length - pendingCount}/${results.length} ready (${pendingCount} pending live client credentials/setup).\n`);
}

runPreflight()
  .catch((err) => {
    console.error('Preflight error:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
