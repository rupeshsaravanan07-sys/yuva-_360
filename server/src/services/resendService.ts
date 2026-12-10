import { Resend, type CreateEmailOptions, type CreateEmailResponse } from 'resend';
import { env, isResendConfigured } from '../config/env';

export interface EmailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface SendResendEmailParams {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
}

export interface SendResendEmailResult {
  ok: boolean;
  messageId?: string;
  error?: string;
  errorCode?: string;
}

export type ResendSendImplementation = (
  payload: CreateEmailOptions,
  apiKey: string,
) => Promise<CreateEmailResponse>;

let customSendImpl: ResendSendImplementation | undefined;

export function setResendSendImplementation(fn?: ResendSendImplementation) {
  customSendImpl = fn;
}

export function resetResendRuntimeState() {
  customSendImpl = undefined;
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/**
 * Redacts Resend API keys (`re_...`), Bearer tokens, and OAuth secrets
 * before persisting error details or logging failures.
 */
export function redactResendErrorText(message: string): string {
  return message
    .replace(/\bre_[A-Za-z0-9_]{8,}\b/g, '[REDACTED_RESEND_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/GOCSPX-[A-Za-z0-9._-]+/g, '[REDACTED_SECRET]')
    .slice(0, 500);
}

export function formatResendFromHeader(
  businessName = env.businessName,
  fromEmail = env.resendFromEmail,
): string {
  const cleanName = sanitizeHeaderValue(businessName) || 'Yuva360 Sports Club';
  const cleanEmail = sanitizeHeaderValue(fromEmail);
  return `${cleanName} <${cleanEmail}>`;
}

export function buildResendEmailPayload(params: SendResendEmailParams): CreateEmailOptions {
  const attachments =
    params.attachments
      ?.filter((a) => a.content.length > 0)
      .map((att) => ({
        filename: sanitizeHeaderValue(att.filename),
        content: att.content,
        contentType: sanitizeHeaderValue(att.contentType),
      })) ?? [];

  return {
    from: formatResendFromHeader(),
    to: sanitizeHeaderValue(params.to),
    subject: sanitizeHeaderValue(params.subject),
    html: params.html,
    text: params.text,
    ...(attachments.length > 0 ? { attachments } : {}),
  };
}

/**
 * Dispatches a transactional email using the official Resend Node.js SDK.
 * Never exposes RESEND_API_KEY in returned errors or logs.
 */
export async function sendResendEmail(
  params: SendResendEmailParams,
): Promise<SendResendEmailResult> {
  if (!isResendConfigured()) {
    return {
      ok: false,
      errorCode: 'RESEND_NOT_CONFIGURED',
      error:
        'Awaiting Resend API credentials (RESEND_API_KEY, RESEND_FROM_EMAIL).',
    };
  }

  const payload = buildResendEmailPayload(params);

  try {
    const response: CreateEmailResponse = customSendImpl
      ? await customSendImpl(payload, env.resendApiKey)
      : await new Resend(env.resendApiKey).emails.send(payload);

    if (response.error || !response.data?.id) {
      const apiError = response.error;
      const rawMsg =
        apiError?.message || 'Resend API did not return a message ID.';
      const statusCode = apiError?.statusCode;
      const errorCode =
        apiError?.name ||
        (typeof statusCode === 'number'
          ? `HTTP_${statusCode}`
          : 'RESEND_API_ERROR');
      return {
        ok: false,
        errorCode,
        error: redactResendErrorText(rawMsg),
      };
    }

    return {
      ok: true,
      messageId: response.data.id,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      errorCode: 'RESEND_TRANSPORT_ERROR',
      error: redactResendErrorText(rawMsg),
    };
  }
}
