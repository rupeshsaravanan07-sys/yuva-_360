import { env } from '../config/env';

export interface EmailOrderItemLine {
  productName: string;
  variantLabel?: string | null;
  quantity: number;
  lineTotal: number;
}

export interface EmailLayoutParams {
  title: string;
  statusBadge: string;
  statusTone?: 'accent' | 'success' | 'warning' | 'danger';
  recipientName: string;
  intro: string;
  orderNumber?: string;
  orderDate?: string;
  paymentMethod?: string;
  paymentStatus?: string;
  orderStatus?: string;
  expectedDeliveryDate?: string;
  totalAmount?: number;
  deliveryAddress?: string;
  deliveryPincode?: string;
  customerEmail?: string;
  items?: EmailOrderItemLine[];
  details?: Array<{ label: string; value: string }>;
  ctaLabel?: string;
  ctaUrl?: string;
  note?: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInr(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

export function renderTransactionalEmail(params: EmailLayoutParams): {
  html: string;
  text: string;
} {
  const siteUrl = (env.frontendUrl || 'https://yuva360-sports-club.onrender.com').replace(
    /\/+$/,
    '',
  );
  const badgeColors =
    params.statusTone === 'danger'
      ? { bg: '#3f1518', text: '#fca5a5', border: '#ef4444' }
      : params.statusTone === 'warning'
        ? { bg: '#3b2e12', text: '#fcd34d', border: '#f59e0b' }
        : params.statusTone === 'success'
          ? { bg: '#123524', text: '#86efac', border: '#22c55e' }
          : { bg: '#222b0c', text: '#C8FF00', border: '#C8FF00' };

  const metaRows: Array<{ label: string; value: string }> = [];
  if (params.orderNumber) metaRows.push({ label: 'Order ID', value: params.orderNumber });
  if (params.orderDate) metaRows.push({ label: 'Order Date', value: params.orderDate });
  if (params.orderStatus) metaRows.push({ label: 'Order Status', value: params.orderStatus });
  if (params.paymentMethod || params.paymentStatus) {
    metaRows.push({
      label: 'Payment',
      value: [params.paymentMethod, params.paymentStatus].filter(Boolean).join(' · '),
    });
  }
  if (params.expectedDeliveryDate) {
    metaRows.push({ label: 'Expected Delivery', value: params.expectedDeliveryDate });
  }
  if (typeof params.totalAmount === 'number') {
    metaRows.push({ label: 'Total Amount', value: formatInr(params.totalAmount) });
  }
  if (params.customerEmail) metaRows.push({ label: 'Customer Email', value: params.customerEmail });
  if (params.deliveryAddress) {
    metaRows.push({
      label: 'Delivery Address',
      value: params.deliveryPincode
        ? `${params.deliveryAddress} (PIN: ${params.deliveryPincode})`
        : params.deliveryAddress,
    });
  }
  if (params.details) {
    for (const d of params.details) {
      if (d.value) metaRows.push(d);
    }
  }

  const metaHtml =
    metaRows.length > 0
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0;border:1px solid #27272a;border-radius:12px;background:#0b0c10;">
          ${metaRows
            .map(
              (row) => `<tr>
                <td style="padding:10px 14px;border-bottom:1px solid #1f2029;color:#a1a1aa;font-size:12px;width:38%;vertical-align:top;">${escapeHtml(row.label)}</td>
                <td style="padding:10px 14px;border-bottom:1px solid #1f2029;color:#f4f4f5;font-size:13px;font-weight:600;vertical-align:top;">${escapeHtml(row.value)}</td>
              </tr>`,
            )
            .join('')}
        </table>`
      : '';

  const itemsHtml =
    params.items && params.items.length > 0
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:18px 0;border:1px solid #27272a;border-radius:12px;background:#0b0c10;">
          <thead>
            <tr>
              <th align="left" style="padding:10px 14px;border-bottom:1px solid #27272a;color:#a1a1aa;font-size:11px;text-transform:uppercase;">Product</th>
              <th align="center" style="padding:10px 10px;border-bottom:1px solid #27272a;color:#a1a1aa;font-size:11px;text-transform:uppercase;">Qty</th>
              <th align="right" style="padding:10px 14px;border-bottom:1px solid #27272a;color:#a1a1aa;font-size:11px;text-transform:uppercase;">Amount</th>
            </tr>
          </thead>
          <tbody>
            ${params.items
              .map(
                (item) => `<tr>
                  <td style="padding:10px 14px;border-bottom:1px solid #1f2029;color:#f4f4f5;font-size:13px;">
                    ${escapeHtml(item.productName)}${item.variantLabel ? `<br><span style="color:#a1a1aa;font-size:11px;">${escapeHtml(item.variantLabel)}</span>` : ''}
                  </td>
                  <td align="center" style="padding:10px 10px;border-bottom:1px solid #1f2029;color:#e4e4e7;font-size:13px;">${item.quantity}</td>
                  <td align="right" style="padding:10px 14px;border-bottom:1px solid #1f2029;color:#f4f4f5;font-size:13px;font-weight:600;">${escapeHtml(formatInr(item.lineTotal))}</td>
                </tr>`,
              )
              .join('')}
          </tbody>
        </table>`
      : '';

  const ctaHtml =
    params.ctaLabel && params.ctaUrl
      ? `<div style="margin:24px 0 8px;">
          <a href="${escapeHtml(params.ctaUrl)}" style="display:inline-block;background:#C8FF00;color:#050507;text-decoration:none;font-weight:800;font-size:12px;letter-spacing:0.08em;text-transform:uppercase;padding:13px 24px;border-radius:999px;">
            ${escapeHtml(params.ctaLabel)}
          </a>
        </div>`
      : '';

  const noteHtml = params.note
    ? `<p style="margin:14px 0 0;padding:12px 14px;border-radius:10px;background:#141720;border:1px solid #27272a;color:#d4d4d8;font-size:12px;line-height:1.6;">${escapeHtml(params.note)}</p>`
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(params.title)}</title>
</head>
<body style="margin:0;padding:0;background:#050507;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#f4f4f5;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#050507;padding:28px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#0e1017;border:1px solid #222530;border-radius:20px;overflow:hidden;">
          <tr>
            <td style="padding:22px 26px;background:#090b10;border-bottom:1px solid #1f222d;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td>
                    <span style="display:inline-block;width:30px;height:30px;line-height:30px;text-align:center;border-radius:8px;background:#C8FF00;color:#050507;font-weight:900;font-size:14px;vertical-align:middle;">Y</span>
                    <span style="margin-left:10px;font-size:16px;font-weight:800;letter-spacing:0.06em;color:#ffffff;text-transform:uppercase;vertical-align:middle;">${escapeHtml(env.businessName)}</span>
                  </td>
                  <td align="right">
                    <span style="display:inline-block;padding:5px 11px;border-radius:999px;background:${badgeColors.bg};border:1px solid ${badgeColors.border};color:${badgeColors.text};font-size:11px;font-weight:700;text-transform:uppercase;">${escapeHtml(params.statusBadge)}</span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:26px;">
              <h1 style="margin:0 0 12px;font-size:22px;line-height:1.3;font-weight:800;color:#ffffff;">${escapeHtml(params.title)}</h1>
              <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#d4d4d8;">Hi ${escapeHtml(params.recipientName)},</p>
              <p style="margin:0 0 14px;font-size:14px;line-height:1.65;color:#e4e4e7;">${escapeHtml(params.intro)}</p>
              ${metaHtml}
              ${itemsHtml}
              ${noteHtml}
              ${ctaHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:18px 26px;background:#090b10;border-top:1px solid #1f222d;font-size:11px;line-height:1.6;color:#a1a1aa;">
              <div style="font-weight:700;color:#e4e4e7;">${escapeHtml(env.businessName)}</div>
              <div>${escapeHtml(env.businessAddress)}</div>
              <div>Contact: ${escapeHtml(env.businessContact)}</div>
              <div style="margin-top:6px;">
                <a href="${escapeHtml(siteUrl)}" style="color:#C8FF00;text-decoration:none;">${escapeHtml(siteUrl)}</a>
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textLines = [
    `${env.businessName} — ${params.title}`,
    `Status: ${params.statusBadge}`,
    '',
    `Hi ${params.recipientName},`,
    params.intro,
    '',
    ...metaRows.map((r) => `${r.label}: ${r.value}`),
    ...(params.items && params.items.length > 0
      ? [
          '',
          'Items:',
          ...params.items.map(
            (i) =>
              `- ${i.productName}${i.variantLabel ? ` (${i.variantLabel})` : ''} x${i.quantity} = ${formatInr(i.lineTotal)}`,
          ),
        ]
      : []),
    ...(params.note ? ['', params.note] : []),
    ...(params.ctaLabel && params.ctaUrl ? ['', `${params.ctaLabel}: ${params.ctaUrl}`] : []),
    '',
    `Website: ${siteUrl}`,
    `Contact: ${env.businessContact}`,
    env.businessAddress,
  ];

  return { html, text: textLines.join('\n') };
}
