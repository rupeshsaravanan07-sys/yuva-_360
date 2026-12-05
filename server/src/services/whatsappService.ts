import { env, isWhatsAppConfigured } from '../config/env';
import { prisma } from '../lib/prisma';

export type FetchLike = typeof fetch;

let customFetch: FetchLike | undefined;

export function setWhatsAppFetchImplementation(fn?: FetchLike) {
  customFetch = fn;
}

export interface WhatsAppTemplatePlaceholders {
  customerName?: string;
  orderId?: string;
  orderDate?: string;
  productDetails?: string;
  totalAmount?: string;
  deliveryDate?: string;
  orderStatus?: string;
  [key: string]: string | number | null | undefined;
}

export interface DispatchTemplateParams {
  orderId?: string | null;
  recipientRole: 'CUSTOMER' | 'OWNER';
  recipientPhone: string;
  eventType: string;
  templateName: string;
  placeholders: WhatsAppTemplatePlaceholders;
  dedupe?: boolean;
}

const META_GRAPH_VERSION = 'v21.0';

/**
 * Normalizes Indian / international phone numbers for Meta WhatsApp Cloud API (digits only with country code).
 */
export function normalizeWhatsAppPhone(rawPhone: string): string {
  const trimmed = (rawPhone || '').trim();
  if (!trimmed || trimmed.startsWith('PENDING_')) return '';
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10 && /^[6-9]\d{9}$/.test(digits)) {
    return `91${digits}`;
  }
  if (digits.length >= 11 && digits.length <= 15) {
    return digits;
  }
  return '';
}

function formatDateReadable(d?: Date | string | null): string {
  if (!d) return 'TBD';
  const date = typeof d === 'string' ? new Date(d) : d;
  if (Number.isNaN(date.getTime())) return 'TBD';
  return date.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'Asia/Kolkata',
  });
}

function buildBodyParameters(placeholders: WhatsAppTemplatePlaceholders) {
  if (placeholders.otpCode !== undefined && placeholders.otpCode !== null) {
    return [{ type: 'text' as const, text: String(placeholders.otpCode).slice(0, 32) }];
  }

  const orderedKeys = [
    'customerName',
    'orderId',
    'orderDate',
    'productDetails',
    'totalAmount',
    'deliveryDate',
    'orderStatus',
  ];

  const params: Array<{ type: 'text'; text: string }> = [];
  for (const key of orderedKeys) {
    const val = placeholders[key];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      params.push({ type: 'text', text: String(val).slice(0, 500) });
    }
  }
  return params;
}

async function callMetaCloudApi(
  toPhone: string,
  templateName: string,
  placeholders: WhatsAppTemplatePlaceholders,
): Promise<{ ok: true; messageId: string } | { ok: false; error: string }> {
  if (!isWhatsAppConfigured()) {
    return {
      ok: false,
      error:
        'WhatsApp Cloud API credentials (WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID) are not configured.',
    };
  }

  const normalizedPhone = normalizeWhatsAppPhone(toPhone);
  if (!normalizedPhone) {
    return { ok: false, error: `Invalid or missing recipient WhatsApp phone: "${toPhone}"` };
  }

  const endpoint = `https://graph.facebook.com/${META_GRAPH_VERSION}/${env.whatsappPhoneNumberId}/messages`;
  const bodyParameters = buildBodyParameters(placeholders);

  const payload = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: normalizedPhone,
    type: 'template',
    template: {
      name: templateName,
      language: { code: 'en' },
      ...(bodyParameters.length > 0
        ? {
            components: [
              {
                type: 'body',
                parameters: bodyParameters,
              },
            ],
          }
        : {}),
    },
  };

  const fetchImpl = customFetch ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    const res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.whatsappAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const data = (await res.json().catch(() => ({}))) as {
      messages?: Array<{ id?: string }>;
      error?: { message?: string; code?: number };
    };

    if (!res.ok || !data.messages?.[0]?.id) {
      const apiMsg =
        data.error?.message || `Meta WhatsApp API returned HTTP ${res.status}`;
      return { ok: false, error: apiMsg };
    }

    return { ok: true, messageId: data.messages[0].id };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Meta WhatsApp API network error',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Logs and dispatches a single approved WhatsApp template notification.
 * Never marks unconfigured or failed dispatches as SENT.
 */
export async function sendTemplateMessage(params: DispatchTemplateParams) {
  if (params.dedupe && params.orderId) {
    const existing = await prisma.whatsappNotificationLog.findFirst({
      where: {
        orderId: params.orderId,
        recipientRole: params.recipientRole,
        eventType: params.eventType,
        status: { in: ['QUEUED', 'SENT', 'DELIVERED'] },
      },
    });
    if (existing) {
      return { skippedDuplicate: true, log: existing };
    }
  }

  const normalized = normalizeWhatsAppPhone(params.recipientPhone);
  const storedPhone = normalized || params.recipientPhone || 'PENDING_PHONE';

  const log = await prisma.whatsappNotificationLog.create({
    data: {
      orderId: params.orderId ?? null,
      recipientRole: params.recipientRole,
      recipientPhone: storedPhone,
      eventType: params.eventType,
      templateName: params.templateName,
      payloadJson: JSON.stringify(params.placeholders),
      status: 'QUEUED',
    },
  });

  // If credentials are absent, keep as QUEUED with honest note (never falsely SENT)
  if (!isWhatsAppConfigured()) {
    const updated = await prisma.whatsappNotificationLog.update({
      where: { id: log.id },
      data: {
        status: 'QUEUED',
        errorMessage:
          'Awaiting WhatsApp Cloud API credentials (WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID).',
      },
    });
    return { skippedDuplicate: false, log: updated };
  }

  const result = await callMetaCloudApi(storedPhone, params.templateName, params.placeholders);
  if (result.ok) {
    const updated = await prisma.whatsappNotificationLog.update({
      where: { id: log.id },
      data: {
        status: 'SENT',
        providerMessageId: result.messageId,
        sentAt: new Date(),
        errorMessage: null,
      },
    });
    return { skippedDuplicate: false, log: updated };
  }

  const failed = await prisma.whatsappNotificationLog.update({
    where: { id: log.id },
    data: {
      status: 'FAILED',
      errorMessage: result.error,
      sentAt: null,
    },
  });
  return { skippedDuplicate: false, log: failed };
}

/**
 * Retries sending an existing QUEUED or FAILED WhatsApp notification log in-place.
 */
export async function retryWhatsappLog(logId: string) {
  const existing = await prisma.whatsappNotificationLog.findUnique({
    where: { id: logId },
  });
  if (!existing) return null;

  let placeholders: WhatsAppTemplatePlaceholders = {};
  if (existing.payloadJson) {
    try {
      placeholders = JSON.parse(existing.payloadJson) as WhatsAppTemplatePlaceholders;
    } catch {
      placeholders = {};
    }
  }

  if (!isWhatsAppConfigured()) {
    return prisma.whatsappNotificationLog.update({
      where: { id: existing.id },
      data: {
        status: 'FAILED',
        errorMessage:
          'WhatsApp Cloud API credentials (WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID) are not configured.',
        sentAt: null,
      },
    });
  }

  const targetPhone =
    existing.recipientRole === 'OWNER' &&
    (!existing.recipientPhone || existing.recipientPhone.startsWith('PENDING_'))
      ? env.ownerWhatsappNumber || process.env.OWNER_WHATSAPP_NUMBER || existing.recipientPhone
      : existing.recipientPhone;

  const result = await callMetaCloudApi(targetPhone, existing.templateName, placeholders);
  if (result.ok) {
    return prisma.whatsappNotificationLog.update({
      where: { id: existing.id },
      data: {
        recipientPhone: normalizeWhatsAppPhone(targetPhone) || existing.recipientPhone,
        status: 'SENT',
        providerMessageId: result.messageId,
        sentAt: new Date(),
        errorMessage: null,
      },
    });
  }

  return prisma.whatsappNotificationLog.update({
    where: { id: existing.id },
    data: {
      status: 'FAILED',
      errorMessage: result.error,
      sentAt: null,
    },
  });
}

async function loadOrderNotificationContext(orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      user: { select: { fullName: true, phone: true } },
      items: true,
    },
  });
  if (!order) return null;

  let shippingPhone = order.user.phone || 'PENDING_PHONE';
  try {
    const parsed = JSON.parse(order.shippingAddressJson) as { phone?: string };
    if (parsed.phone) shippingPhone = parsed.phone;
  } catch {
    // keep customer phone fallback
  }

  const productDetails = order.items
    .map((it) => `${it.productName}${it.variantLabel ? ` (${it.variantLabel})` : ''} x${it.quantity}`)
    .join(', ');

  const basePlaceholders: WhatsAppTemplatePlaceholders = {
    customerName: order.user.fullName,
    orderId: order.orderNumber,
    orderDate: formatDateReadable(order.createdAt),
    productDetails: productDetails || 'Sports gear order',
    totalAmount: `INR ${order.totalAmount}`,
    deliveryDate: formatDateReadable(order.expectedDeliveryDate),
    orderStatus: order.status,
  };

  const ownerPhone =
    env.ownerWhatsappNumber || process.env.OWNER_WHATSAPP_NUMBER || 'PENDING_OWNER_NUMBER';

  return { order, shippingPhone, ownerPhone, basePlaceholders };
}

/**
 * Dispatches customer order confirmation + owner new-order alert + low/out-of-stock alerts.
 */
export async function notifyOrderConfirmation(orderId: string) {
  const ctx = await loadOrderNotificationContext(orderId);
  if (!ctx) return;
  const { order, shippingPhone, ownerPhone, basePlaceholders } = ctx;

  await sendTemplateMessage({
    orderId: order.id,
    recipientRole: 'CUSTOMER',
    recipientPhone: shippingPhone,
    eventType: 'ORDER_CONFIRMED',
    templateName: 'order_confirmation_customer',
    placeholders: basePlaceholders,
    dedupe: true,
  });

  if (order.paymentMethod === 'RAZORPAY' && order.paymentStatus === 'PAID') {
    await sendTemplateMessage({
      orderId: order.id,
      recipientRole: 'CUSTOMER',
      recipientPhone: shippingPhone,
      eventType: 'PAYMENT_CONFIRMED',
      templateName: 'payment_confirmed_customer',
      placeholders: basePlaceholders,
      dedupe: true,
    });
  }

  await sendTemplateMessage({
    orderId: order.id,
    recipientRole: 'OWNER',
    recipientPhone: ownerPhone,
    eventType: 'NEW_ORDER_ALERT',
    templateName: 'new_order_owner',
    placeholders: {
      ...basePlaceholders,
      paymentMethod: order.paymentMethod,
      paymentStatus: order.paymentStatus,
      deliveryPincode: order.deliveryPincode,
    },
    dedupe: true,
  });

  // Check post-reservation stock alerts for ordered SKUs
  for (const item of order.items) {
    const inv = await prisma.inventory.findFirst({
      where: { productId: item.productId, variantId: item.variantId },
      include: { product: { select: { name: true } }, variant: { select: { label: true } } },
    });
    if (!inv) continue;
    const available = inv.currentStock - inv.reservedStock;
    if (available <= 0) {
      await sendTemplateMessage({
        orderId: order.id,
        recipientRole: 'OWNER',
        recipientPhone: ownerPhone,
        eventType: `OUT_OF_STOCK_${inv.id}`,
        templateName: 'out_of_stock_owner',
        placeholders: {
          ...basePlaceholders,
          productDetails: `${inv.product.name} (${inv.variant?.label || 'Standard'}) — 0 left`,
          orderStatus: 'OUT_OF_STOCK',
        },
        dedupe: true,
      });
    } else if (available <= inv.minStockAlert) {
      await sendTemplateMessage({
        orderId: order.id,
        recipientRole: 'OWNER',
        recipientPhone: ownerPhone,
        eventType: `LOW_STOCK_${inv.id}`,
        templateName: 'low_stock_owner',
        placeholders: {
          ...basePlaceholders,
          productDetails: `${inv.product.name} (${inv.variant?.label || 'Standard'}) — ${available} left`,
          orderStatus: 'LOW_STOCK',
        },
        dedupe: true,
      });
    }
  }
}

export async function notifyPaymentFailure(orderId: string, reason?: string) {
  const ctx = await loadOrderNotificationContext(orderId);
  if (!ctx) return;
  const { order, shippingPhone, basePlaceholders } = ctx;

  await sendTemplateMessage({
    orderId: order.id,
    recipientRole: 'CUSTOMER',
    recipientPhone: shippingPhone,
    eventType: 'PAYMENT_FAILED',
    templateName: 'payment_failed_customer',
    placeholders: {
      ...basePlaceholders,
      orderStatus: 'PAYMENT_FAILED',
      failureReason: reason || 'Payment was not completed',
    },
  });
}

const CUSTOMER_STATUS_TEMPLATES: Record<string, { eventType: string; templateName: string }> = {
  ORDER_PLACED: { eventType: 'ORDER_PLACED', templateName: 'order_placed_customer' },
  CONFIRMED: { eventType: 'ORDER_CONFIRMED', templateName: 'order_confirmation_customer' },
  PROCESSING: { eventType: 'ORDER_PROCESSING', templateName: 'order_processing_customer' },
  PACKED: { eventType: 'ORDER_PACKED', templateName: 'order_packed_customer' },
  OUT_FOR_DELIVERY: { eventType: 'ORDER_OUT_FOR_DELIVERY', templateName: 'out_for_delivery_customer' },
  DELIVERED: { eventType: 'ORDER_DELIVERED', templateName: 'order_delivered_customer' },
  CANCELLED: { eventType: 'ORDER_CANCELLED', templateName: 'order_cancelled_customer' },
  RETURN_REQUESTED: { eventType: 'RETURN_REQUEST_UPDATE', templateName: 'return_update_customer' },
  RETURNED: { eventType: 'RETURN_REQUEST_UPDATE', templateName: 'return_update_customer' },
  REFUND_INITIATED: { eventType: 'REFUND_UPDATE', templateName: 'refund_update_customer' },
  REFUNDED: { eventType: 'REFUND_UPDATE', templateName: 'refund_update_customer' },
  EXCHANGE_PROCESSING: { eventType: 'EXCHANGE_UPDATE', templateName: 'exchange_update_customer' },
};

export async function notifyOrderStatusChange(orderId: string, nextStatus: string) {
  const ctx = await loadOrderNotificationContext(orderId);
  if (!ctx) return;
  const { order, shippingPhone, ownerPhone, basePlaceholders } = ctx;

  const tpl = CUSTOMER_STATUS_TEMPLATES[nextStatus];
  if (tpl) {
    await sendTemplateMessage({
      orderId: order.id,
      recipientRole: 'CUSTOMER',
      recipientPhone: shippingPhone,
      eventType: tpl.eventType,
      templateName: tpl.templateName,
      placeholders: { ...basePlaceholders, orderStatus: nextStatus },
    });
  }

  // Notify owner on return/refund requests or successful delivery / cancellation
  if (nextStatus === 'RETURN_REQUESTED') {
    await sendTemplateMessage({
      orderId: order.id,
      recipientRole: 'OWNER',
      recipientPhone: ownerPhone,
      eventType: 'RETURN_REQUEST_OWNER',
      templateName: 'return_request_owner',
      placeholders: { ...basePlaceholders, orderStatus: nextStatus },
    });
  } else if (nextStatus === 'REFUND_INITIATED') {
    await sendTemplateMessage({
      orderId: order.id,
      recipientRole: 'OWNER',
      recipientPhone: ownerPhone,
      eventType: 'REFUND_REQUEST_OWNER',
      templateName: 'refund_request_owner',
      placeholders: { ...basePlaceholders, orderStatus: nextStatus },
    });
  }
}

export async function notifyReturnOrRefundOrExchange(
  orderId: string,
  event: 'RETURN_SUBMITTED' | 'RETURN_APPROVED' | 'RETURN_REJECTED' | 'REFUND_UPDATE' | 'EXCHANGE_UPDATE',
  details: string,
) {
  const ctx = await loadOrderNotificationContext(orderId);
  if (!ctx) return;
  const { order, shippingPhone, ownerPhone, basePlaceholders } = ctx;

  const customerTplMap: Record<typeof event, { eventType: string; templateName: string }> = {
    RETURN_SUBMITTED: { eventType: 'RETURN_REQUEST_UPDATE', templateName: 'return_update_customer' },
    RETURN_APPROVED: { eventType: 'RETURN_REQUEST_UPDATE', templateName: 'return_update_customer' },
    RETURN_REJECTED: { eventType: 'RETURN_REQUEST_UPDATE', templateName: 'return_update_customer' },
    REFUND_UPDATE: { eventType: 'REFUND_UPDATE', templateName: 'refund_update_customer' },
    EXCHANGE_UPDATE: { eventType: 'EXCHANGE_UPDATE', templateName: 'exchange_update_customer' },
  };

  const tpl = customerTplMap[event];
  await sendTemplateMessage({
    orderId: order.id,
    recipientRole: 'CUSTOMER',
    recipientPhone: shippingPhone,
    eventType: tpl.eventType,
    templateName: tpl.templateName,
    placeholders: { ...basePlaceholders, orderStatus: event, productDetails: details },
  });

  if (event === 'RETURN_SUBMITTED') {
    await sendTemplateMessage({
      orderId: order.id,
      recipientRole: 'OWNER',
      recipientPhone: ownerPhone,
      eventType: 'RETURN_REQUEST_OWNER',
      templateName: 'return_request_owner',
      placeholders: { ...basePlaceholders, orderStatus: 'RETURN_REQUESTED', productDetails: details },
    });
  } else if (event === 'REFUND_UPDATE') {
    await sendTemplateMessage({
      orderId: order.id,
      recipientRole: 'OWNER',
      recipientPhone: ownerPhone,
      eventType: 'REFUND_REQUEST_OWNER',
      templateName: 'refund_request_owner',
      placeholders: { ...basePlaceholders, orderStatus: 'REFUND_UPDATE', productDetails: details },
    });
  }
}
