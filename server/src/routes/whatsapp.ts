import crypto from 'crypto';
import express, { Router } from 'express';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';

const router = Router();

/**
 * GET /api/whatsapp/webhook
 * Official Meta WhatsApp Cloud API webhook challenge verification.
 */
router.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (!env.whatsappWebhookVerifyToken) {
    res.status(503).json({
      error: 'WHATSAPP_WEBHOOK_VERIFY_TOKEN is not configured yet.',
    });
    return;
  }

  if (mode === 'subscribe' && token === env.whatsappWebhookVerifyToken && challenge) {
    res.status(200).send(String(challenge));
    return;
  }

  res.status(403).json({ error: 'Invalid WhatsApp webhook verification token.' });
});

/**
 * POST /api/whatsapp/webhook
 * Receives Meta WhatsApp Cloud API delivery status callbacks (sent, delivered, read, failed).
 */
router.post('/webhook', async (req, res) => {
  try {
    if (env.whatsappAppSecret) {
      const signature = req.header('x-hub-signature-256') || '';
      const rawBody = (req as express.Request & { rawBody?: Buffer }).rawBody;
      if (!rawBody || !signature.startsWith('sha256=')) {
        res.status(403).json({ error: 'Missing X-Hub-Signature-256 header.' });
        return;
      }
      const expected = `sha256=${crypto
        .createHmac('sha256', env.whatsappAppSecret)
        .update(rawBody)
        .digest('hex')}`;
      const a = Buffer.from(expected, 'utf8');
      const b = Buffer.from(signature, 'utf8');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        res.status(403).json({ error: 'Invalid webhook signature.' });
        return;
      }
    }

    const body = req.body as {
      entry?: Array<{
        changes?: Array<{
          value?: {
            statuses?: Array<{
              id?: string;
              status?: string;
              errors?: Array<{ message?: string; title?: string; code?: number }>;
            }>;
          };
        }>;
      }>;
    };

    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        for (const st of change.value?.statuses ?? []) {
          if (!st.id || !st.status) continue;
          const mapped =
            st.status === 'delivered' || st.status === 'read'
              ? 'DELIVERED'
              : st.status === 'failed'
                ? 'FAILED'
                : st.status === 'sent'
                  ? 'SENT'
                  : null;
          if (!mapped) continue;

          const errMsg =
            mapped === 'FAILED'
              ? st.errors?.[0]?.message || st.errors?.[0]?.title || 'WhatsApp delivery failed'
              : undefined;

          await prisma.whatsappNotificationLog.updateMany({
            where: { providerMessageId: st.id },
            data: {
              status: mapped,
              ...(errMsg ? { errorMessage: errMsg } : {}),
            },
          });
        }
      }
    }

    res.status(200).json({ status: 'ok' });
  } catch (err) {
    console.error('WhatsApp webhook error:', err);
    res.status(500).json({ error: 'Webhook processing failed.' });
  }
});

export default router;
