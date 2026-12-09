import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { env } from '../src/config/env';
import { prisma } from '../src/lib/prisma';
import {
  resetGmailRuntimeState,
  setGmailAccessTokenProvider,
  setGmailFetchImplementation,
} from '../src/services/gmailService';
import { runDeliveryReminders } from '../src/services/reminderService';
import { seedBaseData } from '../../prisma/seed';

const app = createApp();

describe('Phase 5 — Automated Asia/Kolkata Delivery Reminders via Gmail', () => {
  const custEmail = `cust.p5.${Date.now()}@example.com`;
  let custId = '';
  const createdOrderIds: string[] = [];

  const origGmailId = env.gmailClientId;
  const origGmailSecret = env.gmailClientSecret;
  const origGmailRefresh = env.gmailRefreshToken;
  const origGmailSender = env.gmailSenderEmail;
  const origOwnerEmail = env.businessOwnerEmail;

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    await seedBaseData();

    const reg = await request(app).post('/api/auth/register').send({
      fullName: 'P5 Customer',
      email: custEmail,
      phone: '9840555555',
      password: 'Password123!',
    });
    custId = reg.body.user.id;
  });

  afterEach(() => {
    resetGmailRuntimeState();
    env.gmailClientId = origGmailId;
    env.gmailClientSecret = origGmailSecret;
    env.gmailRefreshToken = origGmailRefresh;
    env.gmailSenderEmail = origGmailSender;
    env.businessOwnerEmail = origOwnerEmail;
  });

  afterAll(async () => {
    for (const oid of createdOrderIds) {
      await prisma.emailNotificationLog.deleteMany({ where: { orderId: oid } }).catch(() => {});
      await prisma.order.delete({ where: { id: oid } }).catch(() => {});
    }
    if (custId) {
      await prisma.emailNotificationLog.deleteMany({ where: { customerId: custId } }).catch(() => {});
      await prisma.user.delete({ where: { id: custId } }).catch(() => {});
    }
    await prisma.$disconnect();
  });

  it('schedules 1-day-before and day-of reminders in Asia/Kolkata without duplicates, skips cancelled/delivered, and handles date changes', async () => {
    env.gmailClientId = 'gmail-client-p5';
    env.gmailClientSecret = 'gmail-secret-p5';
    env.gmailRefreshToken = 'gmail-refresh-p5';
    env.gmailSenderEmail = 'orders@yuva360sports.in';
    env.businessOwnerEmail = 'owner@yuva360sports.in';

    let sendCount = 0;
    setGmailAccessTokenProvider(async () => 'access-token-p5');
    setGmailFetchImplementation(async () => {
      sendCount += 1;
      return new Response(JSON.stringify({ id: `gmail_p5_${sendCount}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    // 2026-12-10 20:00 UTC == 2026-12-11 01:30 IST (tests Asia/Kolkata date boundary!)
    const refDate = new Date('2026-12-10T20:00:00.000Z'); // IST = 2026-12-11
    const deliveryTodayIst = new Date('2026-12-11T09:00:00+05:30');
    const deliveryTomorrowIst = new Date('2026-12-12T10:00:00+05:30');

    const mkOrder = async (suffix: string, status: string, expectedDeliveryDate: Date) => {
      const o = await prisma.order.create({
        data: {
          orderNumber: `ORD-REM-${suffix}-${Date.now()}`,
          userId: custId,
          status,
          paymentMethod: 'COD',
          paymentStatus: 'COD_PENDING_COLLECTION',
          subtotal: 3000,
          deliveryCharge: 49,
          totalAmount: 3049,
          shippingAddressJson: '{}',
          deliveryPincode: '600001',
          expectedDeliveryDate,
        },
      });
      createdOrderIds.push(o.id);
      return o;
    };

    const oTomorrow = await mkOrder('TMR', 'CONFIRMED', deliveryTomorrowIst);
    const oToday = await mkOrder('TDY', 'OUT_FOR_DELIVERY', deliveryTodayIst);
    const oCancelled = await mkOrder('CAN', 'CANCELLED', deliveryTomorrowIst);
    const oDelivered = await mkOrder('DEL', 'DELIVERED', deliveryTodayIst);

    const run1 = await runDeliveryReminders(refDate);
    expect(run1.dayBeforeQueued).toBe(1);
    expect(run1.dayOfQueued).toBe(1);

    // Second run on the same IST day must queue 0 duplicates
    const run2 = await runDeliveryReminders(refDate);
    expect(run2.dayBeforeQueued).toBe(0);
    expect(run2.dayOfQueued).toBe(0);

    expect(await prisma.emailNotificationLog.count({ where: { orderId: oCancelled.id } })).toBe(0);
    expect(await prisma.emailNotificationLog.count({ where: { orderId: oDelivered.id } })).toBe(0);

    const tmrLogs = await prisma.emailNotificationLog.findMany({
      where: {
        orderId: oTomorrow.id,
        notificationType: { startsWith: 'DELIVERY_REMINDER_DAY_BEFORE' },
        deliveryStatus: 'SENT',
      },
    });
    expect(tmrLogs).toHaveLength(2); // Customer + Owner

    const tdyLogs = await prisma.emailNotificationLog.findMany({
      where: {
        orderId: oToday.id,
        notificationType: { startsWith: 'DELIVERY_REMINDER_DAY_OF' },
        deliveryStatus: 'SENT',
      },
    });
    expect(tdyLogs).toHaveLength(2); // Customer + Owner

    // Expected delivery date changed to 2026-12-13 IST -> re-running on 2026-12-12 IST sends reminder for new date cleanly
    const newExpectedIst = new Date('2026-12-13T11:00:00+05:30');
    await prisma.order.update({
      where: { id: oTomorrow.id },
      data: { expectedDeliveryDate: newExpectedIst },
    });
    const runRescheduled = await runDeliveryReminders(new Date('2026-12-12T10:00:00+05:30'));
    expect(runRescheduled.dayBeforeQueued).toBe(1);

    const rescheduledLogs = await prisma.emailNotificationLog.findMany({
      where: {
        orderId: oTomorrow.id,
        notificationType: { startsWith: 'DELIVERY_REMINDER_DAY_BEFORE' },
      },
    });
    expect(rescheduledLogs).toHaveLength(4); // 2 for 2026-12-12 + 2 for 2026-12-13
  });
});
