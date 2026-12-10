import { prisma } from '../lib/prisma';
import { getDateKeyIst, notifyDeliveryReminder } from './notificationService';

export const REMINDER_INTERVAL_MINUTES = 15;

let lastReminderRunAt: Date | null = null;
let lastReminderResult: { dayBeforeQueued: number; dayOfQueued: number } | null = null;

export function getReminderSchedulerStatus() {
  return {
    automatic: true,
    timezone: 'Asia/Kolkata',
    intervalMinutes: REMINDER_INTERVAL_MINUTES,
    lastRunAt: lastReminderRunAt ? lastReminderRunAt.toISOString() : null,
    lastResult: lastReminderResult,
  };
}

function addDaysUtcNoon(dateKeyIst: string, days: number): string {
  const [y, m, d] = dateKeyIst.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() + days);
  return getDateKeyIst(dt);
}

/**
 * Finds orders whose expectedDeliveryDate (evaluated in Asia/Kolkata timezone)
 * is tomorrow (1-day-before reminder) or today (delivery-day reminder),
 * and dispatches transactional email notifications (via Resend) to customer and business owner.
 *
 * Excludes CANCELLED, DELIVERED, RETURNED, and REFUNDED orders,
 * handles expectedDeliveryDate changes cleanly, and guarantees idempotency per target IST date.
 */
export async function runDeliveryReminders(referenceDate = new Date()) {
  const todayIst = getDateKeyIst(referenceDate);
  const tomorrowIst = addDaysUtcNoon(todayIst, 1);

  const terminalStatuses = ['CANCELLED', 'DELIVERED', 'RETURNED', 'REFUNDED'];

  // Query all active non-terminal orders with a scheduled expectedDeliveryDate in a narrow 4-day UTC window around IST today/tomorrow
  const [ty, tm, td] = todayIst.split('-').map(Number);
  const windowStart = new Date(Date.UTC(ty, tm - 1, td - 1, 0, 0, 0));
  const windowEnd = new Date(Date.UTC(ty, tm - 1, td + 2, 23, 59, 59, 999));

  const candidates = await prisma.order.findMany({
    where: {
      status: { notIn: terminalStatuses },
      expectedDeliveryDate: {
        gte: windowStart,
        lte: windowEnd,
      },
    },
    include: { deliveryAssignment: { select: { id: true } } },
  });

  let dayBeforeQueued = 0;
  let dayOfQueued = 0;

  for (const order of candidates) {
    if (!order.expectedDeliveryDate) continue;
    const expectedIst = getDateKeyIst(order.expectedDeliveryDate);

    if (expectedIst === tomorrowIst) {
      const res = await notifyDeliveryReminder(order.id, 'DAY_BEFORE', expectedIst);
      if (res.customerSent || res.ownerSent) {
        dayBeforeQueued += 1;
        if (order.deliveryAssignment) {
          await prisma.deliveryAssignment
            .update({
              where: { id: order.deliveryAssignment.id },
              data: { reminderDayBeforeSentAt: new Date() },
            })
            .catch(() => {});
        }
      }
    } else if (expectedIst === todayIst) {
      const res = await notifyDeliveryReminder(order.id, 'DAY_OF', expectedIst);
      if (res.customerSent || res.ownerSent) {
        dayOfQueued += 1;
        if (order.deliveryAssignment) {
          await prisma.deliveryAssignment
            .update({
              where: { id: order.deliveryAssignment.id },
              data: { reminderDayOfSentAt: new Date() },
            })
            .catch(() => {});
        }
      }
    }
  }

  lastReminderRunAt = new Date();
  lastReminderResult = { dayBeforeQueued, dayOfQueued };
  return lastReminderResult;
}
