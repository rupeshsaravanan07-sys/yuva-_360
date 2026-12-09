import fs from 'fs';
import path from 'path';
import { Prisma } from '@prisma/client';
import PDFDocument from 'pdfkit';
import { env } from '../config/env';
import { prisma } from '../lib/prisma';
import { generateInvoiceNumber } from './checkoutService';

export class InvoiceNotAvailableError extends Error {
  readonly statusCode = 409;
  readonly code = 'INVOICE_NOT_AVAILABLE';

  constructor() {
    super(
      'An invoice is available only for a Razorpay order with confirmed capture or an eligible COD order.',
    );
    this.name = 'InvoiceNotAvailableError';
  }
}

type InvoiceEligibilityOrder = {
  paymentMethod: string;
  paymentStatus: string;
  status: string;
  totalAmount: number;
  payments: Array<{
    method: string;
    status: string;
    amount: number;
    currency: string;
    razorpayPaymentId: string | null;
    refunds: Array<{ status: string; amount: number }>;
  }>;
};

function assertInvoiceEligible(order: InvoiceEligibilityOrder): void {
  if (order.paymentMethod === 'COD') {
    if (
      order.status !== 'CANCELLED' &&
      ['COD_PENDING_COLLECTION', 'PAID'].includes(order.paymentStatus)
    ) {
      return;
    }
    throw new InvoiceNotAvailableError();
  }

  if (order.paymentMethod !== 'RAZORPAY' || order.paymentStatus !== 'PAID') {
    throw new InvoiceNotAvailableError();
  }

  const confirmedCapture = order.payments.some(
    (payment) =>
      payment.method === 'RAZORPAY' &&
      payment.amount === order.totalAmount &&
      payment.currency === 'INR' &&
      Boolean(payment.razorpayPaymentId) &&
      (payment.status === 'CAPTURED' ||
        (payment.status === 'REFUNDED' &&
          payment.refunds.some((refund) => refund.status === 'COMPLETED'))),
  );
  if (!confirmedCapture) throw new InvoiceNotAvailableError();
}

function formatInrText(amount: number): string {
  return `Rs. ${amount.toLocaleString('en-IN')}`;
}

export async function generateInvoicePdfBuffer(orderId: string): Promise<{
  buffer: Buffer;
  invoiceNumber: string;
  filePath: string;
} | null> {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: {
      user: { select: { fullName: true, email: true, phone: true } },
      items: true,
      invoice: true,
      payments: {
        select: {
          method: true,
          status: true,
          amount: true,
          currency: true,
          razorpayPaymentId: true,
          refunds: {
            where: { status: 'COMPLETED' },
            select: { status: true, amount: true },
          },
        },
      },
    },
  });

  if (!order) return null;
  assertInvoiceEligible(order);

  let invoice;
  try {
    invoice = await prisma.invoice.upsert({
      where: { orderId: order.id },
      update: {},
      create: {
        invoiceNumber: generateInvoiceNumber(),
        orderId: order.id,
        ...(env.businessGstin ? { gstin: env.businessGstin } : {}),
      },
    });
  } catch (error) {
    if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
      throw error;
    }

    const existingInvoice = await prisma.invoice.findUnique({
      where: { orderId: order.id },
    });
    if (!existingInvoice) throw error;
    invoice = existingInvoice;
  }

  const invoicesDir = path.resolve(process.cwd(), 'storage', 'invoices');
  fs.mkdirSync(invoicesDir, { recursive: true });
  const filePath = path.join(invoicesDir, `${invoice.invoiceNumber}.pdf`);

  let shipping: Record<string, string> = {};
  try {
    shipping = JSON.parse(order.shippingAddressJson) as Record<string, string>;
  } catch {
    shipping = {};
  }

  const billing: Record<string, string> = shipping;

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header band with Yuva360 Sports Club crest
    doc.rect(0, 0, doc.page.width, 108).fill('#0b0d14');
    doc.circle(64, 44, 15).lineWidth(2.2).stroke('#C8FF00');
    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(12)
      .text('Y360', 48, 39, { width: 32, align: 'center' });
    doc
      .fillColor('#C8FF00')
      .font('Helvetica-Bold')
      .fontSize(19)
      .text(env.businessName, 88, 28, { width: 280 });
    doc
      .fillColor('#d4d4d8')
      .font('Helvetica')
      .fontSize(9)
      .text(env.businessAddress, 88, 54, { width: 280 })
      .text(env.businessContact, 88, 68, { width: 280 });

    const effectiveGstin = invoice!.gstin || env.businessGstin;
    if (effectiveGstin) {
      doc.text(`GSTIN: ${effectiveGstin}`, 88, 82);
    }

    doc
      .fillColor('#ffffff')
      .font('Helvetica-Bold')
      .fontSize(16)
      .text('TAX INVOICE', 380, 30, { align: 'right', width: 165 });
    doc
      .fillColor('#C8FF00')
      .font('Helvetica-Bold')
      .fontSize(10)
      .text(invoice!.invoiceNumber, 380, 52, { align: 'right', width: 165 });
    doc
      .fillColor('#d4d4d8')
      .font('Helvetica')
      .fontSize(9)
      .text(
        `Date: ${new Date(invoice!.issuedAt).toLocaleDateString('en-IN')}`,
        380,
        68,
        { align: 'right', width: 165 },
      );

    // Order Meta Row
    let y = 128;
    doc.fillColor('#18181b').font('Helvetica-Bold').fontSize(10);
    doc.text(`Order ID: ${order.orderNumber}`, 48, y);
    doc.text(`Payment: ${order.paymentMethod} (${order.paymentStatus})`, 280, y, {
      align: 'right',
      width: 265,
    });
    y += 16;
    doc.font('Helvetica').fontSize(9).fillColor('#52525b');
    doc.text(`Order Date: ${new Date(order.createdAt).toLocaleString('en-IN')}`, 48, y);
    doc.text(`Status: ${order.status}`, 280, y, { align: 'right', width: 265 });

    // Billing & Delivery Addresses
    y += 26;
    doc
      .moveTo(48, y)
      .lineTo(545, y)
      .strokeColor('#e4e4e7')
      .stroke();
    y += 14;

    const formatAddrLines = (a: Record<string, string>) => {
      const name = a.recipientName || order.user.fullName;
      const streetLines = [a.addressLine1, a.addressLine2, a.landmark ? `Landmark: ${a.landmark}` : '']
        .filter(Boolean)
        .join(', ');
      const cityPin = [a.city, a.district, a.state, a.pincode || order.deliveryPincode]
        .filter(Boolean)
        .join(', ');
      const phone = a.phone || order.user.phone || '-';
      return `${name}\n${streetLines || '-'}\n${cityPin}\nPhone: ${phone}`;
    };

    doc.fillColor('#18181b').font('Helvetica-Bold').fontSize(10).text('BILLED TO', 48, y);
    doc.text('DELIVERED TO', 310, y);
    y += 15;
    doc.fillColor('#3f3f46').font('Helvetica').fontSize(9);
    doc.text(formatAddrLines(billing), 48, y, { width: 240, lineGap: 2 });
    doc.text(formatAddrLines(shipping), 310, y, { width: 235, lineGap: 2 });

    // Line items table
    y += 92;
    doc.rect(48, y, 497, 22).fill('#18181b');
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9);
    doc.text('#', 56, y + 7, { width: 22 });
    doc.text('Product', 80, y + 7, { width: 225 });
    doc.text('Qty', 310, y + 7, { width: 45, align: 'right' });
    doc.text('Unit Price', 365, y + 7, { width: 80, align: 'right' });
    doc.text('Amount', 455, y + 7, { width: 82, align: 'right' });

    y += 28;
    doc.fillColor('#18181b').font('Helvetica').fontSize(9);
    order.items.forEach((item, idx) => {
      const title = item.variantLabel
        ? `${item.productName} (${item.variantLabel})`
        : item.productName;
      doc.text(String(idx + 1), 56, y, { width: 22 });
      doc.text(title, 80, y, { width: 225 });
      doc.text(String(item.quantity), 310, y, { width: 45, align: 'right' });
      doc.text(formatInrText(item.unitPrice), 365, y, { width: 80, align: 'right' });
      doc.text(formatInrText(item.lineTotal), 455, y, { width: 82, align: 'right' });
      y += 22;
      doc
        .moveTo(48, y - 4)
        .lineTo(545, y - 4)
        .strokeColor('#f4f4f5')
        .stroke();
    });

    // Totals breakdown
    y += 14;
    const summaryRows: Array<[string, string]> = [
      ['Subtotal', formatInrText(order.subtotal)],
      ['Discount / Savings', `- ${formatInrText(order.discountAmount)}`],
      ['Applicable Tax (incl.)', formatInrText(order.taxAmount)],
      ['Delivery Charge', formatInrText(order.deliveryCharge)],
    ];

    doc.font('Helvetica').fontSize(9.5).fillColor('#3f3f46');
    for (const [label, val] of summaryRows) {
      doc.text(label, 340, y, { width: 115, align: 'left' });
      doc.text(val, 455, y, { width: 82, align: 'right' });
      y += 17;
    }

    y += 4;
    doc.rect(330, y, 215, 28).fill('#0b0d14');
    doc.fillColor('#C8FF00').font('Helvetica-Bold').fontSize(11);
    doc.text('GRAND TOTAL', 342, y + 8, { width: 110 });
    doc.text(formatInrText(order.totalAmount), 455, y + 8, { width: 82, align: 'right' });

    // Footer
    doc
      .fillColor('#71717a')
      .font('Helvetica')
      .fontSize(8)
      .text(
        `This is a computer-generated invoice issued by ${env.businessName}. For support contact ${env.businessContact}.`,
        48,
        760,
        { align: 'center', width: 497 },
      );

    doc.end();
  });

  fs.writeFileSync(filePath, buffer);
  if (invoice.pdfStoragePath !== filePath) {
    await prisma.invoice.update({
      where: { id: invoice.id },
      data: { pdfStoragePath: filePath },
    });
  }

  return {
    buffer,
    invoiceNumber: invoice.invoiceNumber,
    filePath,
  };
}
