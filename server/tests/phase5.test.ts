import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { runDeliveryReminders } from '../src/services/reminderService';
import { seedBaseData } from '../../prisma/seed';

const app = createApp();

describe('Phase 5 — Automated Delivery Reminders', () => {
  const custEmail = `cust.p5.${Date.now()}@example.com`;
  let custId = '';
  const createdOrderIds: string[] = [];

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

  afterAll(async () => {
    for (const oid of createdOrderIds) {
      await prisma.whatsappNotificationLog.deleteMany({ where: { orderId: oid } }).catch(() => {});
      await prisma.order.delete({ where: { id: oid } }).catch(() => {});
    }
    if (custId) await prisma.user.delete({ where: { id: custId } }).catch(() => {});
    await prisma.$disconnect();
  });

  it('schedules 1-day-before and day-of reminders without duplicates and skips cancelled/delivered orders', async () => {
    const refDate = new Date(Date.UTC(2026, 11, 10, 9, 0, 0));
    const tomorrow = new Date(Date.UTC(2026, 11, 11, 14, 0, 0));
    const today = new Date(Date.UTC(2026, 11, 10, 15, 0, 0));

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

    const oTomorrow = await mkOrder('TMR', 'CONFIRMED', tomorrow);
    const oToday = await mkOrder('TDY', 'OUT_FOR_DELIVERY', today);
    const oCancelled = await mkOrder('CAN', 'CANCELLED', tomorrow);
    const oDelivered = await mkOrder('DEL', 'DELIVERED', today);

    const run1 = await runDeliveryReminders(refDate);
    expect(run1.dayBeforeQueued).toBe(1);
    expect(run1.dayOfQueued).toBe(1);

    // Second run on same day must queue 0 duplicates
    const run2 = await runDeliveryReminders(refDate);
    expect(run2.dayBeforeQueued).toBe(0);
    expect(run2.dayOfQueued).toBe(0);

    const cancelledLogs = await prisma.whatsappNotificationLog.count({
      where: { orderId: oCancelled.id },
    });
    const deliveredLogs = await prisma.whatsappNotificationLog.count({
      where: { orderId: oDelivered.id },
    });
    expect(cancelledLogs).toBe(0);
    expect(deliveredLogs).toBe(0);

    const tmrLogs = await prisma.whatsappNotificationLog.findMany({
      where: { orderId: oTomorrow.id, eventType: 'DELIVERY_REMINDER_DAY_BEFORE' },
    });
    expect(tmrLogs).toHaveLength(2); // Customer + Owner

    const tdyLogs = await prisma.whatsappNotificationLog.findMany({
      where: { orderId: oToday.id, eventType: 'DELIVERY_REMINDER_DAY_OF' },
    });
    expect(tdyLogs).toHaveLength(2); // Customer + Owner
  });
});
