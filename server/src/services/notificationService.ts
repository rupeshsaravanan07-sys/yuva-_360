import { Prisma } from '@prisma/client';
import { env, isResendConfigured } from '../config/env';
import { prisma } from '../lib/prisma';
import { renderTransactionalEmail, type EmailLayoutParams } from './emailTemplates';
import { sendResendEmail, type EmailAttachment } from './resendService';
import { generateInvoicePdfBuffer } from './invoiceService';

export interface DispatchEmailParams {
  customerId?: string | null;
  orderId?: string | null;
  recipientEmail: string;
  recipientRole: 'CUSTOMER' | 'OWNER';
  notificationType: string;
  idempotencyKey?: string;
  subject: string;
  layout: EmailLayoutParams;
  attachInvoicePdf?: boolean;
}

function formatDateIst(date: Date | null | undefined): string {
  if (!date) return 'Scheduled';
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(date);
}

export function getDateKeyIst(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function parseShippingAddress(jsonStr: string): string {
  try {
    const a = JSON.parse(jsonStr) as Record<string, string | undefined>;
    return [
      a.recipientName,
      a.addressLine1,
      a.addressLine2,
      a.landmark ? `Landmark: ${a.landmark}` : undefined,
      a.city,
      a.district,
      a.state,
      a.phone ? `Phone: ${a.phone}` : undefined,
    ]
      .filter(Boolean)
      .join(', ');
  } catch {
    return 'Tamil Nadu delivery address';
  }
}

const SENSITIVE_TOKEN_NOTIFICATION_TYPES = new Set([
  'PASSWORD_RESET',
  'EMAIL_VERIFICATION',
  'GOOGLE_LINK_VERIFICATION',
]);

function isSensitiveCtaUrl(notificationType: string, ctaUrl?: string): boolean {
  if (SENSITIVE_TOKEN_NOTIFICATION_TYPES.has(notificationType) && ctaUrl) {
    return true;
  }
  if (!ctaUrl) return false;
  return /[?&]token=|\/reset-password|\/verify-email|verify-google-link/i.test(ctaUrl);
}

export function buildRedactedEmailPayloadSnapshot(
  notificationType: string,
  layout: EmailLayoutParams,
  attachInvoicePdf?: boolean,
): string {
  const redactCta = isSensitiveCtaUrl(notificationType, layout.ctaUrl);
  const sanitizedLayout: EmailLayoutParams = redactCta
    ? { ...layout, ctaUrl: undefined }
    : layout;
  return JSON.stringify({
    layout: sanitizedLayout,
    attachInvoicePdf: Boolean(attachInvoicePdf),
    ...(redactCta ? { ctaUrlRedacted: true } : {}),
  });
}

export async function dispatchEmailNotification(params: DispatchEmailParams) {
  const cleanEmail = params.recipientEmail.trim();
  const payloadSnapshot = buildRedactedEmailPayloadSnapshot(
    params.notificationType,
    params.layout,
    params.attachInvoicePdf,
  );

  if (params.idempotencyKey) {
    const existing = await prisma.emailNotificationLog.findUnique({
      where: { idempotencyKey: params.idempotencyKey },
    });
    if (
      existing &&
      (existing.deliveryStatus === 'SENT' || existing.deliveryStatus === 'PROCESSING')
    ) {
      return { skippedDuplicate: true, log: existing };
    }
  }

  let log;
  if (params.idempotencyKey) {
    try {
      const existing = await prisma.emailNotificationLog.findUnique({
        where: { idempotencyKey: params.idempotencyKey },
      });
      if (existing) {
        log = await prisma.emailNotificationLog.update({
          where: { id: existing.id },
          data: {
            recipientEmail: cleanEmail || existing.recipientEmail,
            subject: params.subject,
            deliveryStatus: 'PROCESSING',
            attemptCount: { increment: 1 },
            lastAttemptAt: new Date(),
            errorDetails: null,
            hasAttachment: Boolean(params.attachInvoicePdf),
            payloadJson: payloadSnapshot,
          },
        });
      } else {
        log = await prisma.emailNotificationLog.create({
          data: {
            customerId: params.customerId ?? null,
            orderId: params.orderId ?? null,
            recipientEmail: cleanEmail || 'MISSING_RECIPIENT_EMAIL',
            recipientRole: params.recipientRole,
            notificationType: params.notificationType,
            idempotencyKey: params.idempotencyKey,
            subject: params.subject,
            deliveryStatus: 'PROCESSING',
            attemptCount: 1,
            lastAttemptAt: new Date(),
            hasAttachment: Boolean(params.attachInvoicePdf),
            payloadJson: payloadSnapshot,
          },
        });
      }
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
        const winner = await prisma.emailNotificationLog.findUnique({
          where: { idempotencyKey: params.idempotencyKey },
        });
        if (winner) return { skippedDuplicate: true, log: winner };
      }
      throw err;
    }
  } else {
    log = await prisma.emailNotificationLog.create({
      data: {
        customerId: params.customerId ?? null,
        orderId: params.orderId ?? null,
        recipientEmail: cleanEmail || 'MISSING_RECIPIENT_EMAIL',
        recipientRole: params.recipientRole,
        notificationType: params.notificationType,
        subject: params.subject,
        deliveryStatus: 'PROCESSING',
        attemptCount: 1,
        lastAttemptAt: new Date(),
        hasAttachment: Boolean(params.attachInvoicePdf),
        payloadJson: payloadSnapshot,
      },
    });
  }

  if (!cleanEmail || !cleanEmail.includes('@')) {
    const updated = await prisma.emailNotificationLog.update({
      where: { id: log.id },
      data: {
        deliveryStatus: 'FAILED',
        errorDetails:
          params.recipientRole === 'OWNER'
            ? 'Missing BUSINESS_OWNER_EMAIL configuration.'
            : 'Customer account has no verified email address.',
        lastAttemptAt: new Date(),
      },
    });
    return { skippedDuplicate: false, log: updated };
  }

  if (!isResendConfigured()) {
    const updated = await prisma.emailNotificationLog.update({
      where: { id: log.id },
      data: {
        deliveryStatus: 'PENDING',
        errorDetails:
          'Awaiting Resend API credentials (RESEND_API_KEY, RESEND_FROM_EMAIL).',
        lastAttemptAt: new Date(),
      },
    });
    return { skippedDuplicate: false, log: updated };
  }

  const attachments: EmailAttachment[] = [];
  let attachNoteError: string | null = null;
  if (params.attachInvoicePdf && params.orderId) {
    try {
      const pdf = await generateInvoicePdfBuffer(params.orderId);
      if (pdf) {
        attachments.push({
          filename: `${pdf.invoiceNumber}.pdf`,
          contentType: 'application/pdf',
          content: pdf.buffer,
        });
      }
    } catch (err) {
      attachNoteError = err instanceof Error ? err.message : 'Invoice PDF attachment skipped.';
    }
  }

  const rendered = renderTransactionalEmail(params.layout);
  const sendRes = await sendResendEmail({
    to: cleanEmail,
    subject: params.subject,
    html: rendered.html,
    text: rendered.text,
    attachments,
  });

  if (sendRes.ok && sendRes.messageId) {
    const updated = await prisma.emailNotificationLog.update({
      where: { id: log.id },
      data: {
        deliveryStatus: 'SENT',
        // Reuses existing `gmailMessageId` column as a provider-neutral provider message ID (stores Resend email ID).
        gmailMessageId: sendRes.messageId,
        hasAttachment: attachments.length > 0,
        errorDetails: attachNoteError,
        lastAttemptAt: new Date(),
      },
    });
    return { skippedDuplicate: false, log: updated };
  }

  const updated = await prisma.emailNotificationLog.update({
    where: { id: log.id },
    data: {
      deliveryStatus: 'FAILED',
      gmailMessageId: null,
      errorDetails: sendRes.error || 'Resend email delivery failed.',
      lastAttemptAt: new Date(),
    },
  });
  return { skippedDuplicate: false, log: updated };
}

export async function retryEmailNotificationLog(logId: string) {
  const log = await prisma.emailNotificationLog.findUnique({ where: { id: logId } });
  if (!log) return null;
  if (log.deliveryStatus === 'SENT') return log;

  let recipientEmail = log.recipientEmail;
  if (
    log.recipientRole === 'OWNER' &&
    (!recipientEmail || recipientEmail === 'MISSING_RECIPIENT_EMAIL')
  ) {
    recipientEmail = env.businessOwnerEmail || '';
  }

  let parsed: {
    layout?: EmailLayoutParams;
    attachInvoicePdf?: boolean;
    ctaUrlRedacted?: boolean;
  } = {};
  try {
    parsed = JSON.parse(log.payloadJson || '{}') as {
      layout?: EmailLayoutParams;
      attachInvoicePdf?: boolean;
      ctaUrlRedacted?: boolean;
    };
  } catch {
    parsed = {};
  }

  if (
    parsed.ctaUrlRedacted ||
    (SENSITIVE_TOKEN_NOTIFICATION_TYPES.has(log.notificationType) && !parsed.layout?.ctaUrl)
  ) {
    return prisma.emailNotificationLog.update({
      where: { id: log.id },
      data: {
        deliveryStatus: 'FAILED',
        attemptCount: { increment: 1 },
        lastAttemptAt: new Date(),
        errorDetails:
          'Security verification/reset tokens are never stored in logs; ask the customer to request a new link.',
      },
    });
  }

  const layout: EmailLayoutParams = parsed.layout ?? {
    title: log.subject,
    statusBadge: log.notificationType.replace(/_/g, ' '),
    recipientName: log.recipientRole === 'OWNER' ? 'Store Owner' : 'Customer',
    intro: 'Please view your latest update from Yuva360 Sports Club.',
  };

  if (!recipientEmail || !recipientEmail.includes('@')) {
    return prisma.emailNotificationLog.update({
      where: { id: log.id },
      data: {
        deliveryStatus: 'FAILED',
        attemptCount: { increment: 1 },
        lastAttemptAt: new Date(),
        errorDetails:
          log.recipientRole === 'OWNER'
            ? 'Missing BUSINESS_OWNER_EMAIL configuration.'
            : 'Customer account has no email address.',
      },
    });
  }

  if (!isResendConfigured()) {
    return prisma.emailNotificationLog.update({
      where: { id: log.id },
      data: {
        recipientEmail,
        deliveryStatus: 'FAILED',
        attemptCount: { increment: 1 },
        lastAttemptAt: new Date(),
        errorDetails:
          'Resend API credentials are not configured in environment variables.',
      },
    });
  }

  await prisma.emailNotificationLog.update({
    where: { id: log.id },
    data: {
      recipientEmail,
      deliveryStatus: 'PROCESSING',
      attemptCount: { increment: 1 },
      lastAttemptAt: new Date(),
      errorDetails: null,
    },
  });

  const attachments: EmailAttachment[] = [];
  if (parsed.attachInvoicePdf && log.orderId) {
    try {
      const pdf = await generateInvoicePdfBuffer(log.orderId);
      if (pdf) {
        attachments.push({
          filename: `${pdf.invoiceNumber}.pdf`,
          contentType: 'application/pdf',
          content: pdf.buffer,
        });
      }
    } catch {
      // Ignore attachment unavailability on retry if order is not eligible
    }
  }

  const rendered = renderTransactionalEmail(layout);
  const sendRes = await sendResendEmail({
    to: recipientEmail,
    subject: log.subject,
    html: rendered.html,
    text: rendered.text,
    attachments,
  });

  return prisma.emailNotificationLog.update({
    where: { id: log.id },
    data: sendRes.ok && sendRes.messageId
      ? {
          recipientEmail,
          deliveryStatus: 'SENT',
          // Reuses existing `gmailMessageId` column as a provider-neutral provider message ID (stores Resend email ID).
          gmailMessageId: sendRes.messageId,
          hasAttachment: attachments.length > 0,
          errorDetails: null,
          lastAttemptAt: new Date(),
        }
      : {
          recipientEmail,
          deliveryStatus: 'FAILED',
          gmailMessageId: null,
          errorDetails: sendRes.error || 'Resend retry failed.',
          lastAttemptAt: new Date(),
        },
  });
}

export async function notifyRegistrationVerification(params: {
  userId: string;
  email: string;
  fullName: string;
  verificationUrl?: string;
  alreadyVerified?: boolean;
}) {
  const siteUrl = (env.frontendUrl || 'https://yuva360-sports-club.onrender.com').replace(
    /\/+$/,
    '',
  );
  return dispatchEmailNotification({
    customerId: params.userId,
    recipientEmail: params.email,
    recipientRole: 'CUSTOMER',
    notificationType: 'REGISTRATION_VERIFICATION',
    subject: params.alreadyVerified
      ? `Welcome to ${env.businessName}!`
      : `Verify your ${env.businessName} email address`,
    layout: {
      title: params.alreadyVerified
        ? 'Welcome to Yuva360 Sports Club'
        : 'Confirm Your Email Address',
      statusBadge: params.alreadyVerified ? 'Account Ready' : 'Verify Email',
      statusTone: 'success',
      recipientName: params.fullName,
      intro: params.alreadyVerified
        ? 'Your Yuva360 Sports Club account is ready. You can now shop equipment, track deliveries, and download invoices.'
        : 'Thank you for creating your Yuva360 Sports Club account. Click the button below within 24 hours to verify your email address.',
      ctaLabel: params.verificationUrl ? 'Verify Email Address' : 'Visit Storefront',
      ctaUrl: params.verificationUrl || `${siteUrl}/account`,
    },
  });
}

export async function notifyPasswordReset(params: {
  userId: string;
  email: string;
  fullName: string;
  resetUrl: string;
}) {
  return dispatchEmailNotification({
    customerId: params.userId,
    recipientEmail: params.email,
    recipientRole: 'CUSTOMER',
    notificationType: 'PASSWORD_RESET',
    subject: `Reset your ${env.businessName} password`,
    layout: {
      title: 'Password Reset Request',
      statusBadge: 'Security',
      statusTone: 'warning',
      recipientName: params.fullName,
      intro:
        'We received a request to reset the password for your Yuva360 Sports Club account. Use the button below within 30 minutes to set a new password.',
      note: 'If you did not request a password reset, you can safely ignore this email — your password has not changed.',
      ctaLabel: 'Reset Password',
      ctaUrl: params.resetUrl,
    },
  });
}

export async function notifyGoogleLinkVerification(params: {
  userId: string;
  email: string;
  fullName: string;
  verifyUrl: string;
}) {
  return dispatchEmailNotification({
    customerId: params.userId,
    recipientEmail: params.email,
    recipientRole: 'CUSTOMER',
    notificationType: 'GOOGLE_LINK_VERIFICATION',
    subject: `Confirm linking Google Sign-In to your ${env.businessName} account`,
    layout: {
      title: 'Confirm Google Account Linking',
      statusBadge: 'Account Security',
      statusTone: 'warning',
      recipientName: params.fullName,
      intro:
        'Someone initiated linking Google Sign-In to the existing Yuva360 Sports Club account registered with this email address. Confirm ownership using the button below (valid for 15 minutes).',
      note: 'If you did not try to link Google Sign-In, do not click this link. Your existing orders and password remain protected.',
      ctaLabel: 'Confirm Account Link',
      ctaUrl: params.verifyUrl,
    },
  });
}

export async function checkAndNotifyInventoryAlerts(inventoryIds?: string[]) {
  const ownerEmail = env.businessOwnerEmail;
  const rows = await prisma.inventory.findMany({
    where: inventoryIds && inventoryIds.length > 0 ? { id: { in: inventoryIds } } : undefined,
    include: {
      product: { select: { name: true, isActive: true, isArchived: true } },
      variant: { select: { label: true } },
    },
  });

  const dateIst = getDateKeyIst(new Date());
  const siteUrl = (env.frontendUrl || 'https://yuva360-sports-club.onrender.com').replace(
    /\/+$/,
    '',
  );

  for (const inv of rows) {
    if (!inv.product.isActive || inv.product.isArchived) continue;
    const available = inv.currentStock - inv.reservedStock;
    const productTitle = inv.variant
      ? `${inv.product.name} (${inv.variant.label})`
      : inv.product.name;

    if (available <= 0) {
      await dispatchEmailNotification({
        recipientEmail: ownerEmail,
        recipientRole: 'OWNER',
        notificationType: 'OUT_OF_STOCK_ALERT_OWNER',
        idempotencyKey: `OUT_OF_STOCK:${inv.id}:${dateIst}:${inv.currentStock}:${inv.reservedStock}`,
        subject: `[Out of Stock Alert] ${productTitle} — ${env.businessName}`,
        layout: {
          title: 'Product Out of Stock Alert',
          statusBadge: 'Out of Stock',
          statusTone: 'danger',
          recipientName: 'Store Owner',
          intro: `${productTitle} now has 0 units available for new orders.`,
          details: [
            { label: 'Product', value: productTitle },
            { label: 'Current Stock', value: String(inv.currentStock) },
            { label: 'Reserved Stock', value: String(inv.reservedStock) },
            { label: 'Available Stock', value: String(Math.max(0, available)) },
          ],
          ctaLabel: 'Replenish in Admin Inventory',
          ctaUrl: `${siteUrl}/admin`,
        },
      });
    } else if (available <= inv.minStockAlert) {
      await dispatchEmailNotification({
        recipientEmail: ownerEmail,
        recipientRole: 'OWNER',
        notificationType: 'LOW_STOCK_ALERT_OWNER',
        idempotencyKey: `LOW_STOCK:${inv.id}:${dateIst}:${inv.currentStock}:${inv.reservedStock}`,
        subject: `[Low Stock Alert] ${productTitle} (${available} left) — ${env.businessName}`,
        layout: {
          title: 'Low-Stock Product Alert',
          statusBadge: 'Low Stock',
          statusTone: 'warning',
          recipientName: 'Store Owner',
          intro: `${productTitle} is running low and has reached your minimum alert threshold (${inv.minStockAlert} units).`,
          details: [
            { label: 'Product', value: productTitle },
            { label: 'Available Stock', value: String(available) },
            { label: 'Alert Threshold', value: String(inv.minStockAlert) },
          ],
          ctaLabel: 'Manage Inventory',
          ctaUrl: `${siteUrl}/admin`,
        },
      });
    }
  }
}

export async function notifyOrderConfirmation(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: true, items: true },
  });
  if (!order) return;

  const isVerifiedPaidOnline =
    order.paymentMethod === 'RAZORPAY' && order.paymentStatus === 'PAID';
  const isConfirmedCod =
    order.paymentMethod === 'COD' &&
    order.status !== 'CANCELLED' &&
    order.paymentStatus !== 'FAILED';

  if (!isVerifiedPaidOnline && !isConfirmedCod) {
    return;
  }

  const siteUrl = (env.frontendUrl || 'https://yuva360-sports-club.onrender.com').replace(
    /\/+$/,
    '',
  );
  const address = parseShippingAddress(order.shippingAddressJson);
  const orderDate = formatDateIst(order.createdAt);
  const expectedDate = formatDateIst(order.expectedDeliveryDate);
  const itemLines = order.items.map((it) => ({
    productName: it.productName,
    variantLabel: it.variantLabel,
    quantity: it.quantity,
    lineTotal: it.lineTotal,
  }));

  if (order.user.email) {
    await dispatchEmailNotification({
      customerId: order.userId,
      orderId: order.id,
      recipientEmail: order.user.email,
      recipientRole: 'CUSTOMER',
      notificationType: 'ORDER_CONFIRMATION',
      idempotencyKey: `ORDER_CONFIRMATION:${order.id}:CUSTOMER`,
      subject: `Order Confirmed ${order.orderNumber} — ${env.businessName}`,
      attachInvoicePdf: true,
      layout: {
        title: 'Your Order is Confirmed',
        statusBadge: order.status,
        statusTone: 'success',
        recipientName: order.user.fullName,
        intro:
          order.paymentMethod === 'RAZORPAY'
            ? `Thank you for your purchase! We have verified your Razorpay payment and confirmed order ${order.orderNumber}. Your tax invoice PDF is attached.`
            : `Thank you for your Cash on Delivery order ${order.orderNumber}! Stock has been reserved and your invoice PDF is attached.`,
        orderNumber: order.orderNumber,
        orderDate,
        orderStatus: order.status,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        expectedDeliveryDate: expectedDate,
        totalAmount: order.totalAmount,
        deliveryAddress: address,
        deliveryPincode: order.deliveryPincode,
        items: itemLines,
        ctaLabel: 'Track Order & Invoice',
        ctaUrl: `${siteUrl}/order-confirmation/${order.id}`,
      },
    });

    if (isVerifiedPaidOnline) {
      await dispatchEmailNotification({
        customerId: order.userId,
        orderId: order.id,
        recipientEmail: order.user.email,
        recipientRole: 'CUSTOMER',
        notificationType: 'PAYMENT_CONFIRMATION',
        idempotencyKey: `PAYMENT_CONFIRMATION:${order.id}:CUSTOMER`,
        subject: `Payment Received for ${order.orderNumber} — ${env.businessName}`,
        layout: {
          title: 'Payment Verified & Received',
          statusBadge: 'PAID',
          statusTone: 'success',
          recipientName: order.user.fullName,
          intro: `We have verified your payment of ₹${order.totalAmount.toLocaleString('en-IN')} for order ${order.orderNumber}.`,
          orderNumber: order.orderNumber,
          orderDate,
          paymentMethod: order.paymentMethod,
          paymentStatus: order.paymentStatus,
          totalAmount: order.totalAmount,
          ctaLabel: 'View Order Details',
          ctaUrl: `${siteUrl}/order-confirmation/${order.id}`,
        },
      });
    }
  }

  const ownerType =
    order.paymentMethod === 'COD' ? 'COD_ORDER_OWNER' : 'NEW_ORDER_OWNER';
  await dispatchEmailNotification({
    orderId: order.id,
    recipientEmail: env.businessOwnerEmail,
    recipientRole: 'OWNER',
    notificationType: ownerType,
    idempotencyKey: `${ownerType}:${order.id}:OWNER`,
    subject: `[New ${order.paymentMethod} Order] ${order.orderNumber} — ₹${order.totalAmount.toLocaleString('en-IN')}`,
    layout: {
      title:
        order.paymentMethod === 'COD'
          ? `New COD Order: ${order.orderNumber}`
          : `New Paid Order: ${order.orderNumber}`,
      statusBadge: order.paymentMethod === 'COD' ? 'COD Order' : 'Paid Order',
      statusTone: 'accent',
      recipientName: 'Store Owner',
      intro: `${order.user.fullName} placed order ${order.orderNumber} via ${order.paymentMethod}.`,
      orderNumber: order.orderNumber,
      orderDate,
      orderStatus: order.status,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      expectedDeliveryDate: expectedDate,
      totalAmount: order.totalAmount,
      customerEmail: order.user.email || 'Not provided',
      deliveryAddress: address,
      deliveryPincode: order.deliveryPincode,
      items: itemLines,
      ctaLabel: 'Open Order in Admin',
      ctaUrl: `${siteUrl}/admin`,
    },
  });

  if (isVerifiedPaidOnline) {
    await dispatchEmailNotification({
      orderId: order.id,
      recipientEmail: env.businessOwnerEmail,
      recipientRole: 'OWNER',
      notificationType: 'PAYMENT_SUCCESS_OWNER',
      idempotencyKey: `PAYMENT_SUCCESS_OWNER:${order.id}:OWNER`,
      subject: `[Payment Captured] ${order.orderNumber} (₹${order.totalAmount.toLocaleString('en-IN')})`,
      layout: {
        title: `Razorpay Payment Captured: ${order.orderNumber}`,
        statusBadge: 'PAID',
        statusTone: 'success',
        recipientName: 'Store Owner',
        intro: `Razorpay payment of ₹${order.totalAmount.toLocaleString('en-IN')} was verified and settled for ${order.orderNumber}.`,
        orderNumber: order.orderNumber,
        customerEmail: order.user.email || 'Not provided',
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        totalAmount: order.totalAmount,
        ctaLabel: 'View Admin Dashboard',
        ctaUrl: `${siteUrl}/admin`,
      },
    });
  }

  const affectedInventoryIds: string[] = [];
  for (const item of order.items) {
    const inv = await prisma.inventory.findFirst({
      where: { productId: item.productId, variantId: item.variantId },
      select: { id: true },
    });
    if (inv) affectedInventoryIds.push(inv.id);
  }
  await checkAndNotifyInventoryAlerts(affectedInventoryIds);
}

export async function notifyPaymentFailure(orderId: string, reason?: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: true },
  });
  if (!order || order.paymentStatus === 'PAID') return;

  const siteUrl = (env.frontendUrl || 'https://yuva360-sports-club.onrender.com').replace(
    /\/+$/,
    '',
  );

  if (order.user.email) {
    await dispatchEmailNotification({
      customerId: order.userId,
      orderId: order.id,
      recipientEmail: order.user.email,
      recipientRole: 'CUSTOMER',
      notificationType: 'PAYMENT_FAILED',
      subject: `Payment Issue for Order ${order.orderNumber} — ${env.businessName}`,
      layout: {
        title: 'Online Payment Not Completed',
        statusBadge: 'Payment Failed',
        statusTone: 'danger',
        recipientName: order.user.fullName,
        intro: `Your Razorpay payment for order ${order.orderNumber} could not be completed. Stock was not deducted.`,
        orderNumber: order.orderNumber,
        orderDate: formatDateIst(order.createdAt),
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        totalAmount: order.totalAmount,
        note: reason || 'You can safely retry online payment from your order page.',
        ctaLabel: 'Check Order & Retry',
        ctaUrl: `${siteUrl}/order-confirmation/${order.id}`,
      },
    });
  }

  await dispatchEmailNotification({
    orderId: order.id,
    recipientEmail: env.businessOwnerEmail,
    recipientRole: 'OWNER',
    notificationType: 'PAYMENT_FAILED_OWNER',
    subject: `[Payment Failed] ${order.orderNumber} — ${env.businessName}`,
    layout: {
      title: `Payment Failure Recorded: ${order.orderNumber}`,
      statusBadge: 'Payment Failed',
      statusTone: 'danger',
      recipientName: 'Store Owner',
      intro: `A Razorpay payment attempt failed for ${order.user.fullName} on order ${order.orderNumber}.`,
      orderNumber: order.orderNumber,
      customerEmail: order.user.email || 'Not provided',
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      totalAmount: order.totalAmount,
      note: reason,
      ctaLabel: 'View in Admin Portal',
      ctaUrl: `${siteUrl}/admin`,
    },
  });
}

const CUSTOMER_STATUS_META: Record<
  string,
  { title: string; badge: string; tone: 'accent' | 'success' | 'warning' | 'danger'; msg: string }
> = {
  ORDER_PLACED: {
    title: 'Order Placed',
    badge: 'Placed',
    tone: 'accent',
    msg: 'Your order has been placed.',
  },
  CONFIRMED: {
    title: 'Order Confirmed',
    badge: 'Confirmed',
    tone: 'success',
    msg: 'Your order has been confirmed and queued for fulfillment.',
  },
  PROCESSING: {
    title: 'Order Being Processed',
    badge: 'Processing',
    tone: 'accent',
    msg: 'Our store team is currently preparing your gear.',
  },
  PACKED: {
    title: 'Order Packed & Ready',
    badge: 'Packed',
    tone: 'accent',
    msg: 'Your order has been packed and is ready for dispatch via our delivery team.',
  },
  OUT_FOR_DELIVERY: {
    title: 'Out for Delivery',
    badge: 'Out for Delivery',
    tone: 'accent',
    msg: 'Great news — our Yuva360 delivery staff is on the way with your order.',
  },
  DELIVERED: {
    title: 'Order Delivered',
    badge: 'Delivered',
    tone: 'success',
    msg: 'Your order has been delivered successfully. Thank you for choosing Yuva360 Sports Club!',
  },
  DELIVERY_FAILED: {
    title: 'Delivery Attempt Unsuccessful',
    badge: 'Delivery Failed',
    tone: 'danger',
    msg: 'Our delivery team could not complete delivery on this attempt. Our team will contact you to reschedule.',
  },
  CANCELLED: {
    title: 'Order Cancelled',
    badge: 'Cancelled',
    tone: 'danger',
    msg: 'Your order has been cancelled and any reserved inventory has been released.',
  },
  RETURN_REQUESTED: {
    title: 'Return Request Received',
    badge: 'Return Requested',
    tone: 'warning',
    msg: 'We have received your return/exchange request and our team is reviewing it.',
  },
  RETURNED: {
    title: 'Returned Item Received',
    badge: 'Returned',
    tone: 'accent',
    msg: 'Our delivery team has collected/received your returned item.',
  },
  REFUND_INITIATED: {
    title: 'Refund Initiated',
    badge: 'Refund Initiated',
    tone: 'warning',
    msg: 'A refund for your order has been initiated.',
  },
  REFUNDED: {
    title: 'Refund Completed',
    badge: 'Refunded',
    tone: 'success',
    msg: 'Your refund has been completed.',
  },
  EXCHANGE_PROCESSING: {
    title: 'Exchange Processing',
    badge: 'Exchange Processing',
    tone: 'accent',
    msg: 'Your product exchange is being processed by our team.',
  },
};

export async function notifyOrderStatusChange(
  orderId: string,
  nextStatus: string,
  note?: string,
) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: true, items: true },
  });
  if (!order) return;

  const siteUrl = (env.frontendUrl || 'https://yuva360-sports-club.onrender.com').replace(
    /\/+$/,
    '',
  );
  const meta = CUSTOMER_STATUS_META[nextStatus] ?? {
    title: `Order Update: ${nextStatus.replace(/_/g, ' ')}`,
    badge: nextStatus.replace(/_/g, ' '),
    tone: 'accent' as const,
    msg: `Your order status has been updated to ${nextStatus.replace(/_/g, ' ')}.`,
  };

  if (order.user.email) {
    await dispatchEmailNotification({
      customerId: order.userId,
      orderId: order.id,
      recipientEmail: order.user.email,
      recipientRole: 'CUSTOMER',
      notificationType: `ORDER_STATUS_${nextStatus}`,
      subject: `${meta.title}: ${order.orderNumber} — ${env.businessName}`,
      layout: {
        title: meta.title,
        statusBadge: meta.badge,
        statusTone: meta.tone,
        recipientName: order.user.fullName,
        intro: meta.msg,
        orderNumber: order.orderNumber,
        orderDate: formatDateIst(order.createdAt),
        orderStatus: nextStatus,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        expectedDeliveryDate: formatDateIst(order.expectedDeliveryDate),
        totalAmount: order.totalAmount,
        note,
        ctaLabel: 'Track Your Order',
        ctaUrl: `${siteUrl}/order-confirmation/${order.id}`,
      },
    });
  }

  const ownerStatusNotifications: Record<
    string,
    { type: string; title: string; tone: 'accent' | 'success' | 'warning' | 'danger' }
  > = {
    CANCELLED: {
      type: 'ORDER_CANCELLED_OWNER',
      title: `Order Cancelled: ${order.orderNumber}`,
      tone: 'danger',
    },
    OUT_FOR_DELIVERY: {
      type: 'OUT_FOR_DELIVERY_OWNER',
      title: `Order Out for Delivery: ${order.orderNumber}`,
      tone: 'accent',
    },
    DELIVERY_FAILED: {
      type: 'DELIVERY_FAILED_OWNER',
      title: `Delivery Failed: ${order.orderNumber}`,
      tone: 'danger',
    },
    DELIVERED: {
      type: 'DELIVERED_OWNER',
      title: `Order Delivered: ${order.orderNumber}`,
      tone: 'success',
    },
    RETURN_REQUESTED: {
      type: 'RETURN_REQUEST_OWNER',
      title: `Return Requested: ${order.orderNumber}`,
      tone: 'warning',
    },
    REFUND_INITIATED: {
      type: 'REFUND_REQUEST_OWNER',
      title: `Refund Initiated: ${order.orderNumber}`,
      tone: 'warning',
    },
  };

  const ownerMeta = ownerStatusNotifications[nextStatus];
  if (ownerMeta) {
    await dispatchEmailNotification({
      orderId: order.id,
      recipientEmail: env.businessOwnerEmail,
      recipientRole: 'OWNER',
      notificationType: ownerMeta.type,
      subject: `[${nextStatus.replace(/_/g, ' ')}] ${order.orderNumber} — ${env.businessName}`,
      layout: {
        title: ownerMeta.title,
        statusBadge: nextStatus.replace(/_/g, ' '),
        statusTone: ownerMeta.tone,
        recipientName: 'Store Owner',
        intro: `Order ${order.orderNumber} transitioned to ${nextStatus.replace(/_/g, ' ')}.`,
        orderNumber: order.orderNumber,
        customerEmail: order.user.email || 'Not provided',
        orderStatus: nextStatus,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        totalAmount: order.totalAmount,
        deliveryAddress: parseShippingAddress(order.shippingAddressJson),
        deliveryPincode: order.deliveryPincode,
        note,
        ctaLabel: 'Open Admin Orders',
        ctaUrl: `${siteUrl}/admin`,
      },
    });
  }
}

export async function notifyDeliveryAssigned(orderId: string, staffName: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: true },
  });
  if (!order) return;

  const siteUrl = (env.frontendUrl || 'https://yuva360-sports-club.onrender.com').replace(
    /\/+$/,
    '',
  );

  await dispatchEmailNotification({
    orderId: order.id,
    recipientEmail: env.businessOwnerEmail,
    recipientRole: 'OWNER',
    notificationType: 'DELIVERY_ASSIGNED_OWNER',
    subject: `[Delivery Assigned] ${order.orderNumber} → ${staffName}`,
    layout: {
      title: `Delivery Staff Assigned: ${order.orderNumber}`,
      statusBadge: 'Assigned',
      statusTone: 'accent',
      recipientName: 'Store Owner',
      intro: `Order ${order.orderNumber} has been assigned to delivery staff ${staffName}.`,
      orderNumber: order.orderNumber,
      customerEmail: order.user.email || 'Not provided',
      expectedDeliveryDate: formatDateIst(order.expectedDeliveryDate),
      deliveryAddress: parseShippingAddress(order.shippingAddressJson),
      deliveryPincode: order.deliveryPincode,
      details: [{ label: 'Delivery Staff', value: staffName }],
      ctaLabel: 'View Delivery Status',
      ctaUrl: `${siteUrl}/admin`,
    },
  });
}

export async function notifyReturnOrRefundOrExchange(
  orderId: string,
  event:
    | 'RETURN_SUBMITTED'
    | 'RETURN_APPROVED'
    | 'RETURN_REJECTED'
    | 'REFUND_UPDATE'
    | 'REFUND_COMPLETED'
    | 'EXCHANGE_UPDATE',
  details: string,
) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: true },
  });
  if (!order) return;

  const siteUrl = (env.frontendUrl || 'https://yuva360-sports-club.onrender.com').replace(
    /\/+$/,
    '',
  );

  const map: Record<
    typeof event,
    { title: string; badge: string; tone: 'accent' | 'success' | 'warning' | 'danger' }
  > = {
    RETURN_SUBMITTED: {
      title: 'Return / Exchange Request Submitted',
      badge: 'Request Received',
      tone: 'warning',
    },
    RETURN_APPROVED: {
      title: 'Return Request Approved',
      badge: 'Approved',
      tone: 'success',
    },
    RETURN_REJECTED: {
      title: 'Return Request Update',
      badge: 'Rejected',
      tone: 'danger',
    },
    REFUND_UPDATE: {
      title: 'Refund Initiated / Update',
      badge: 'Refund Update',
      tone: 'warning',
    },
    REFUND_COMPLETED: {
      title: 'Refund Completed',
      badge: 'Refunded',
      tone: 'success',
    },
    EXCHANGE_UPDATE: {
      title: 'Exchange Request Update',
      badge: 'Exchange',
      tone: 'accent',
    },
  };
  const meta = map[event];

  if (order.user.email) {
    await dispatchEmailNotification({
      customerId: order.userId,
      orderId: order.id,
      recipientEmail: order.user.email,
      recipientRole: 'CUSTOMER',
      notificationType: event,
      subject: `${meta.title}: ${order.orderNumber} — ${env.businessName}`,
      layout: {
        title: meta.title,
        statusBadge: meta.badge,
        statusTone: meta.tone,
        recipientName: order.user.fullName,
        intro: details,
        orderNumber: order.orderNumber,
        orderDate: formatDateIst(order.createdAt),
        orderStatus: order.status,
        paymentMethod: order.paymentMethod,
        paymentStatus: order.paymentStatus,
        totalAmount: order.totalAmount,
        ctaLabel: 'View Return / Order Details',
        ctaUrl: `${siteUrl}/order-confirmation/${order.id}`,
      },
    });
  }

  if (
    event === 'RETURN_SUBMITTED' ||
    event === 'REFUND_UPDATE' ||
    event === 'REFUND_COMPLETED' ||
    event === 'EXCHANGE_UPDATE'
  ) {
    const ownerType =
      event === 'RETURN_SUBMITTED'
        ? 'RETURN_REQUEST_OWNER'
        : event === 'EXCHANGE_UPDATE'
          ? 'EXCHANGE_REQUEST_OWNER'
          : 'REFUND_REQUEST_OWNER';

    await dispatchEmailNotification({
      orderId: order.id,
      recipientEmail: env.businessOwnerEmail,
      recipientRole: 'OWNER',
      notificationType: ownerType,
      subject: `[${meta.badge}] ${order.orderNumber} — ${env.businessName}`,
      layout: {
        title: `${meta.title}: ${order.orderNumber}`,
        statusBadge: meta.badge,
        statusTone: meta.tone,
        recipientName: 'Store Owner',
        intro: details,
        orderNumber: order.orderNumber,
        customerEmail: order.user.email || 'Not provided',
        orderStatus: order.status,
        totalAmount: order.totalAmount,
        ctaLabel: 'Open Admin Returns',
        ctaUrl: `${siteUrl}/admin`,
      },
    });
  }
}

export async function notifyDeliveryReminder(
  orderId: string,
  kind: 'DAY_BEFORE' | 'DAY_OF',
  targetDateIst: string,
) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { user: true, items: true },
  });
  if (!order) return { customerSent: false, ownerSent: false };

  const siteUrl = (env.frontendUrl || 'https://yuva360-sports-club.onrender.com').replace(
    /\/+$/,
    '',
  );
  const notificationType =
    kind === 'DAY_BEFORE' ? 'DELIVERY_REMINDER_DAY_BEFORE' : 'DELIVERY_REMINDER_DAY_OF';
  const address = parseShippingAddress(order.shippingAddressJson);
  const expectedDate = formatDateIst(order.expectedDeliveryDate);
  const codNote =
    order.paymentMethod === 'COD' && order.paymentStatus !== 'PAID'
      ? `Cash on Delivery amount to keep ready: ₹${order.totalAmount.toLocaleString('en-IN')}.`
      : undefined;

  let customerSent = false;
  if (order.user.email) {
    const custRes = await dispatchEmailNotification({
      customerId: order.userId,
      orderId: order.id,
      recipientEmail: order.user.email,
      recipientRole: 'CUSTOMER',
      notificationType,
      idempotencyKey: `REMINDER_${kind}:${order.id}:${targetDateIst}:CUSTOMER`,
      subject:
        kind === 'DAY_BEFORE'
          ? `Delivery Tomorrow: Order ${order.orderNumber} — ${env.businessName}`
          : `Arriving Today: Order ${order.orderNumber} — ${env.businessName}`,
      layout: {
        title:
          kind === 'DAY_BEFORE'
            ? 'Your Order Arrives Tomorrow'
            : 'Your Order is Scheduled for Delivery Today',
        statusBadge: kind === 'DAY_BEFORE' ? 'Tomorrow' : 'Today',
        statusTone: 'accent',
        recipientName: order.user.fullName,
        intro:
          kind === 'DAY_BEFORE'
            ? `Reminder: Your Yuva360 Sports Club order ${order.orderNumber} is scheduled for delivery tomorrow (${expectedDate}).`
            : `Reminder: Your Yuva360 Sports Club order ${order.orderNumber} is scheduled for delivery today (${expectedDate}).`,
        orderNumber: order.orderNumber,
        orderStatus: order.status,
        expectedDeliveryDate: expectedDate,
        totalAmount: order.totalAmount,
        deliveryAddress: address,
        deliveryPincode: order.deliveryPincode,
        note: codNote,
        ctaLabel: 'Track Delivery',
        ctaUrl: `${siteUrl}/order-confirmation/${order.id}`,
      },
    });
    customerSent = !custRes.skippedDuplicate;
  }

  const ownerRes = await dispatchEmailNotification({
    orderId: order.id,
    recipientEmail: env.businessOwnerEmail,
    recipientRole: 'OWNER',
    notificationType: `${notificationType}_OWNER`,
    idempotencyKey: `REMINDER_${kind}:${order.id}:${targetDateIst}:OWNER`,
    subject:
      kind === 'DAY_BEFORE'
        ? `[Tomorrow's Delivery] ${order.orderNumber} (PIN ${order.deliveryPincode})`
        : `[Today's Delivery] ${order.orderNumber} (PIN ${order.deliveryPincode})`,
    layout: {
      title:
        kind === 'DAY_BEFORE'
          ? `Tomorrow's Scheduled Delivery: ${order.orderNumber}`
          : `Today's Scheduled Delivery: ${order.orderNumber}`,
      statusBadge: kind === 'DAY_BEFORE' ? 'Due Tomorrow' : 'Due Today',
      statusTone: 'warning',
      recipientName: 'Store Owner',
      intro: `Delivery reminder for ${order.user.fullName}'s order ${order.orderNumber}.`,
      orderNumber: order.orderNumber,
      customerEmail: order.user.email || 'Not provided',
      orderStatus: order.status,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      expectedDeliveryDate: expectedDate,
      totalAmount: order.totalAmount,
      deliveryAddress: address,
      deliveryPincode: order.deliveryPincode,
      note: codNote,
      ctaLabel: 'Open Admin Deliveries',
      ctaUrl: `${siteUrl}/admin`,
    },
  });

  return { customerSent, ownerSent: !ownerRes.skippedDuplicate };
}
