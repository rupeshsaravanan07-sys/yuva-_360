import fs from 'fs';
import path from 'path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import {
  env,
  isCloudinaryConfigured,
  isGoogleAuthConfigured,
  isRazorpayConfigured,
  isResendConfigured,
} from './config/env';
import { prisma } from './lib/prisma';
import { apiRateLimiter } from './middleware/rateLimit';
import authRoutes from './routes/auth';
import profileRoutes from './routes/profile';
import catalogRoutes from './routes/catalog';
import cartRoutes from './routes/cart';
import inventoryRoutes from './routes/inventory';
import pincodeRoutes from './routes/pincodes';
import ordersRoutes from './routes/orders';
import checkoutRoutes from './routes/checkout';
import adminPincodeRoutes from './routes/adminPincodes';
import adminAuthRoutes from './routes/adminAuth';
import adminProductRoutes from './routes/adminProducts';
import adminOrderRoutes from './routes/adminOrders';
import adminReturnRoutes from './routes/adminReturns';
import returnRoutes from './routes/returns';
import deliveryRoutes from './routes/delivery';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
      contentSecurityPolicy: env.isProd
        ? {
            directives: {
              defaultSrc: ["'self'"],
              scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
              styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
              fontSrc: ["'self'", 'https://fonts.gstatic.com'],
              imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
              connectSrc: [
                "'self'",
                'https://api.razorpay.com',
                'https://lumberjack.razorpay.com',
                'https://lumberjack-metrics.razorpay.com',
              ],
              frameSrc: ["'self'", 'https://api.razorpay.com', 'https://checkout.razorpay.com'],
              formAction: ["'self'", 'https://api.razorpay.com'],
            },
          }
        : false,
    }),
  );
  app.use(
    cors({
      origin: env.frontendUrl,
      credentials: true,
    }),
  );
  // Capture raw body for HMAC-SHA256 webhook verification (e.g. Razorpay webhooks)
  app.use(
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );
  app.use(cookieParser());
  app.use('/uploads', express.static(path.resolve(process.cwd(), 'public', 'uploads')));
  app.use('/api', apiRateLimiter);

  app.get('/api/health', async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.json({
        status: 'ok',
        service: 'yuva360-sports-club-api',
        phase: 8,
        environment: env.nodeEnv,
        integrations: {
          razorpayConfigured: isRazorpayConfigured(),
          googleAuthConfigured: isGoogleAuthConfigured(),
          emailConfigured: isResendConfigured(),
          resendConfigured: isResendConfigured(),
          cloudinaryConfigured: isCloudinaryConfigured(),
        },
      });
    } catch (err) {
      console.error('Healthcheck DB error:', err);
      res.status(503).json({ status: 'error', error: 'Database unavailable' });
    }
  });

  app.use('/api/auth', authRoutes);
  app.use('/api/profile', profileRoutes);
  app.use('/api', catalogRoutes);
  app.use('/api/cart', cartRoutes);
  app.use('/api/inventory', inventoryRoutes);
  app.use('/api/pincodes', pincodeRoutes);
  app.use('/api/checkout', checkoutRoutes);
  app.use('/api/returns', returnRoutes);
  app.use('/api/delivery', deliveryRoutes);

  // Admin routes (strictly protected via requireAdminAuth)
  app.use('/api/admin/auth', adminAuthRoutes);
  app.use('/api/admin/pincodes', adminPincodeRoutes);
  app.use('/api/admin', adminProductRoutes);
  app.use('/api/admin', adminOrderRoutes);
  app.use('/api/admin', adminReturnRoutes);

  app.use('/api', ordersRoutes);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  // Production SPA static bundle serving when dist/ exists
  const distDir = path.resolve(process.cwd(), 'dist');
  const distIndex = path.join(distDir, 'index.html');
  if ((env.isProd || process.env.SERVE_STATIC === 'true') && fs.existsSync(distIndex)) {
    app.use(express.static(distDir, { maxAge: '7d', index: false }));
    app.get(/^\/(?!api|uploads).*/, (_req, res) => {
      res.sendFile(distIndex);
    });
  }

  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      console.error('Unhandled server error:', err);
      res.status(500).json({
        error: env.isProd
          ? 'An unexpected server error occurred.'
          : err instanceof Error
            ? err.message
            : 'Internal server error',
      });
    },
  );

  return app;
}
