import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import {
  buildResendEmailPayload,
  formatResendFromHeader,
  redactResendErrorText,
  resetResendRuntimeState,
  sendResendEmail,
  setResendSendImplementation,
} from '../src/services/resendService';

describe('Resend service unit tests', () => {
  const origApiKey = env.resendApiKey;
  const origFromEmail = env.resendFromEmail;
  const origBusinessName = env.businessName;

  beforeEach(() => {
    resetResendRuntimeState();
    env.resendApiKey = '';
    env.resendFromEmail = 'orders@yuva360.in';
    env.businessName = 'Yuva360 Sports Club';
  });

  afterEach(() => {
    resetResendRuntimeState();
    env.resendApiKey = origApiKey;
    env.resendFromEmail = origFromEmail;
    env.businessName = origBusinessName;
  });

  it('returns RESEND_NOT_CONFIGURED when RESEND_API_KEY or RESEND_FROM_EMAIL is missing', async () => {
    const result = await sendResendEmail({
      to: 'customer@example.com',
      subject: 'Test Subject',
      html: '<p>Hello</p>',
      text: 'Hello',
    });

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('RESEND_NOT_CONFIGURED');
    expect(result.error).toMatch(/RESEND_API_KEY|RESEND_FROM_EMAIL|not configured/i);
  });

  it('formats From header cleanly with business name and verified yuva360.in domain', () => {
    expect(formatResendFromHeader('Yuva360 Sports Club', 'orders@yuva360.in')).toBe(
      'Yuva360 Sports Club <orders@yuva360.in>',
    );
    expect(formatResendFromHeader('Yuva360\r\nSports Club', ' orders@yuva360.in ')).toBe(
      'Yuva360 Sports Club <orders@yuva360.in>',
    );
  });

  it('builds Resend payload with HTML, text, and PDF attachment buffer', () => {
    const pdfBytes = Buffer.from('%PDF-1.4 sample invoice', 'utf8');
    const payload = buildResendEmailPayload({
      to: 'player@example.com',
      subject: 'Order Confirmation',
      html: '<h1>Confirmed</h1>',
      text: 'Confirmed',
      attachments: [
        {
          filename: 'INV-1001.pdf',
          contentType: 'application/pdf',
          content: pdfBytes,
        },
      ],
    });

    expect(payload.from).toBe('Yuva360 Sports Club <orders@yuva360.in>');
    expect(payload.to).toBe('player@example.com');
    expect(payload.subject).toBe('Order Confirmation');
    expect(payload.html).toBe('<h1>Confirmed</h1>');
    expect(payload.text).toBe('Confirmed');
    expect(payload.attachments).toHaveLength(1);
    expect(payload.attachments?.[0]?.filename).toBe('INV-1001.pdf');
    expect(payload.attachments?.[0]?.contentType).toBe('application/pdf');
    expect(Buffer.isBuffer(payload.attachments?.[0]?.content)).toBe(true);
    expect((payload.attachments?.[0]?.content as Buffer).toString('utf8')).toContain('%PDF-1.4');
  });

  it('sends email via Resend SDK hook and returns Resend message ID', async () => {
    env.resendApiKey = 're_test_1234567890abcdef';
    let capturedApiKey = '';
    let capturedSubject = '';

    setResendSendImplementation(async (payload, apiKey) => {
      capturedApiKey = apiKey;
      capturedSubject = payload.subject ?? '';
      return {
        data: { id: 're_msg_001' },
        error: null,
        headers: null,
      };
    });

    const result = await sendResendEmail({
      to: 'customer@example.com',
      subject: 'Welcome to Yuva360',
      html: '<p>Welcome</p>',
      text: 'Welcome',
    });

    expect(result).toEqual({
      ok: true,
      messageId: 're_msg_001',
    });
    expect(capturedApiKey).toBe('re_test_1234567890abcdef');
    expect(capturedSubject).toBe('Welcome to Yuva360');
  });

  it('redacts Resend API keys and Bearer secrets from error messages', () => {
    const raw = 'Unauthorized with Bearer re_live_secretKey9988776655 and key re_12345_abcde';
    const redacted = redactResendErrorText(raw);

    expect(redacted).not.toContain('re_live_secretKey9988776655');
    expect(redacted).not.toContain('re_12345_abcde');
    expect(redacted).toContain('[REDACTED_RESEND_KEY]');
  });

  it('handles SDK error response cleanly and redacts leaked API key in error message', async () => {
    env.resendApiKey = 're_test_secret_987654321';

    setResendSendImplementation(async () => ({
      data: null,
      error: {
        name: 'validation_error',
        statusCode: 403,
        message: 'Invalid API key re_test_secret_987654321 for domain',
      },
      headers: null,
    }));

    const result = await sendResendEmail({
      to: 'customer@example.com',
      subject: 'Invoice',
      html: '<p>Invoice</p>',
      text: 'Invoice',
    });

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('validation_error');
    expect(result.error).not.toContain('re_test_secret_987654321');
    expect(result.error).toContain('[REDACTED_RESEND_KEY]');
  });

  it('handles thrown transport exceptions safely with redaction', async () => {
    env.resendApiKey = 're_test_exception_key_123';

    setResendSendImplementation(async () => {
      throw new Error('Network timeout using Authorization: Bearer re_test_exception_key_123');
    });

    const result = await sendResendEmail({
      to: 'customer@example.com',
      subject: 'Delivery Update',
      html: '<p>Shipped</p>',
      text: 'Shipped',
    });

    expect(result.ok).toBe(false);
    expect(result.errorCode).toBe('RESEND_TRANSPORT_ERROR');
    expect(result.error).not.toContain('re_test_exception_key_123');
    expect(result.error).toContain('[REDACTED_RESEND_KEY]');
  });
});
