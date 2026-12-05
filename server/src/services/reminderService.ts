import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { sendTemplateMessage } from './whatsappService';

export const REMINDER_INTERVAL_MINUTES = 15;

let lastReminderRunAt: string | null = null;
let lastReminderResult: { dayBeforeQueued: number; dayOfQueued: number } | null = null;

export function getReminderSchedulerStatus() {
  return {
    automatic: true,
    intervalMinutes: REMINDER_INTERVAL_MINUTES,
    lastRunAt: lastReminderRunAt,
    lastResult: lastReminderResult,
  };
}

function startOfDayUTC(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 0, 0, 0, 0));
}

function endOfDayUTC(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999));
}

/**
 * Automated delivery reminders:
 * - One day before expected delivery date -> customer + owner
 * - On expected delivery date -> customer + owner
 * Skips cancelled and already-delivered orders, and guarantees zero duplicate reminders.
 */
export async function runDeliveryReminders(referenceDate = new Date()) {
  const todayStart = startOfDayUTC(referenceDate);
  const todayEnd = endOfDayUTC(referenceDate);

  const tomorrowRef = new Date(todayStart);
  tomorrowRef.setUTCDate(tomorrowRef.getUTCDate() + 1);
  const tomorrowStart = startOfDayUTC(tomorrowRef);
  const tomorrowEnd = endOfDayUTC(tomorrowRef);

  const excludedStatuses = ['CANCELLED', 'DELIVERED', 'RETURNED', 'REFUNDED'];

  const [dayBeforeCandidates, dayOfCandidates] = await Promise.all([
    prisma.order.findMany({
      where: {
        status: { notIn: excludedStatuses },
        expectedDeliveryDate: { gte: tomorrowStart, lte: tomorrowEnd },
      },
      include: {
        user: { select: { fullName: true, phone: true } },
        items: true,
      },
    }),
    prisma.order.findMany({
      where: {
        status: { notIn: excludedStatuses },
        expectedDeliveryDate: { gte: todayStart, lte: todayEnd },
      },
      include: {
        user: { select: { fullName: true, phone: true } },
        items: true,
      },
    }),
  ]);

  const ownerPhone =
    env.ownerWhatsappNumber || process.env.OWNER_WHATSAPP_NUMBER || 'PENDING_OWNER_NUMBER';

  let dayBeforeQueued = 0;
  let dayOfQueued = 0;

  for (const order of dayBeforeCandidates) {
    const alreadySent = await prisma.whatsappNotificationLog.findFirst({
      where: { orderId: order.id, eventType: 'DELIVERY_REMINDER_DAY_BEFORE' },
      select: { id: true },
    });
    if (alreadySent) continue;

    const placeholders = {
      customerName: order.user.fullName,
      orderId: order.orderNumber,
      orderDate: order.createdAt.toLocaleDateString('en-IN'),
      productDetails: order.items.map((i) => `${i.productName} x${i.quantity}`).join(', ') || 'Sports gear',
      totalAmount: `INR ${order.totalAmount}`,
      deliveryDate: order.expectedDeliveryDate?.toLocaleDateString('en-IN') || 'Tomorrow',
      orderStatus: order.status,
    };

    await Promise.all([
      sendTemplateMessage({
        orderId: order.id,
        recipientRole: 'CUSTOMER',
        recipientPhone: order.user.phone || 'PENDING_PHONE',
        eventType: 'DELIVERY_REMINDER_DAY_BEFORE',
        templateName: 'delivery_reminder_day_before_customer',
        placeholders,
        dedupe: true,
      }),
      sendTemplateMessage({
        orderId: order.id,
        recipientRole: 'OWNER',
        recipientPhone: ownerPhone,
        eventType: 'DELIVERY_REMINDER_DAY_BEFORE',
        templateName: 'delivery_reminder_day_before_owner',
        placeholders,
        dedupe: true,
      }),
    ]);

    dayBeforeQueued += 1;
  }

  for (const order of dayOfCandidates) {
    const alreadySent = await prisma.whatsappNotificationLog.findFirst({
      where: { orderId: order.id, eventType: 'DELIVERY_REMINDER_DAY_OF' },
      select: { id: true },
    });
    if (alreadySent) continue;

    const placeholders = {
      customerName: order.user.fullName,
      orderId: order.orderNumber,
      orderDate: order.createdAt.toLocaleDateString('en-IN'),
      productDetails: order.items.map((i) => `${i.productName} x${i.quantity}`).join(', ') || 'Sports gear',
      totalAmount: `INR ${order.totalAmount}`,
      deliveryDate: order.expectedDeliveryDate?.toLocaleDateString('en-IN') || 'Today',
      orderStatus: order.status,
    };

    await Promise.all([
      sendTemplateMessage({
        orderId: order.id,
        recipientRole: 'CUSTOMER',
        recipientPhone: order.user.phone || 'PENDING_PHONE',
        eventType: 'DELIVERY_REMINDER_DAY_OF',
        templateName: 'delivery_reminder_day_of_customer',
        placeholders,
        dedupe: true,
      }),
      sendTemplateMessage({
        orderId: order.id,
        recipientRole: 'OWNER',
        recipientPhone: ownerPhone,
        eventType: 'DELIVERY_REMINDER_DAY_OF',
        templateName: 'delivery_reminder_day_of_owner',
        placeholders,
        dedupe: true,
      }),
    ]);

    dayOfQueued += 1;
  }

  const result = { dayBeforeQueued, dayOfQueued };
  lastReminderRunAt = new Date().toISOString();
  lastReminderResult = result;
  return result;
}
