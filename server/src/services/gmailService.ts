import { OAuth2Client } from 'google-auth-library';
import { env, isGmailConfigured } from '../config/env';

export interface EmailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface SendGmailMessageParams {
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
}

export interface SendGmailMessageResult {
  ok: boolean;
  messageId?: string;
  error?: string;
  errorCode?: string;
}

export type GmailFetchLike = typeof fetch;
export type GmailAccessTokenProvider = (forceRefresh?: boolean) => Promise<string>;

let customFetch: GmailFetchLike | undefined;
let customTokenProvider: GmailAccessTokenProvider | undefined;
let cachedToken: { value: string; expiresAtMs: number } | null = null;

export function setGmailFetchImplementation(fn?: GmailFetchLike) {
  customFetch = fn;
}

export function setGmailAccessTokenProvider(fn?: GmailAccessTokenProvider) {
  customTokenProvider = fn;
  cachedToken = null;
}

export function resetGmailRuntimeState() {
  customFetch = undefined;
  customTokenProvider = undefined;
  cachedToken = null;
}

function encodeBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function encodeMimeWordUtf8(value: string): string {
  const clean = sanitizeHeaderValue(value);
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function wrapBase64Lines(base64: string): string {
  return base64.replace(/(.{1,76})/g, '$1\r\n').trimEnd();
}

export function buildRawMimeMessage(params: {
  from: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  attachments?: EmailAttachment[];
}): string {
  const from = sanitizeHeaderValue(params.from);
  const to = sanitizeHeaderValue(params.to);
  const subject = encodeMimeWordUtf8(params.subject);
  const altBoundary = `y360_alt_${Date.now().toString(36)}`;
  const mixedBoundary = `y360_mix_${Date.now().toString(36)}`;

  const altPart = [
    `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
    '',
    `--${altBoundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64Lines(Buffer.from(params.text, 'utf8').toString('base64')),
    '',
    `--${altBoundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64Lines(Buffer.from(params.html, 'utf8').toString('base64')),
    '',
    `--${altBoundary}--`,
  ].join('\r\n');

  const attachments = params.attachments?.filter((a) => a.content.length > 0) ?? [];
  if (attachments.length === 0) {
    const message = [
      `From: ${from}`,
      `To: ${to}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      altPart,
    ].join('\r\n');
    return encodeBase64Url(message);
  }

  const attachmentParts = attachments.map((att) =>
    [
      `--${mixedBoundary}`,
      `Content-Type: ${sanitizeHeaderValue(att.contentType)}; name="${sanitizeHeaderValue(att.filename)}"`,
      `Content-Disposition: attachment; filename="${sanitizeHeaderValue(att.filename)}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64Lines(att.content.toString('base64')),
    ].join('\r\n'),
  );

  const fullMessage = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixedBoundary}"`,
    '',
    `--${mixedBoundary}`,
    altPart,
    '',
    ...attachmentParts,
    '',
    `--${mixedBoundary}--`,
  ].join('\r\n');

  return encodeBase64Url(fullMessage);
}

function redactErrorText(message: string): string {
  return message
    .replace(/ya29\.[A-Za-z0-9._-]+/g, '[REDACTED_TOKEN]')
    .replace(/1\/\/[A-Za-z0-9._-]+/g, '[REDACTED_REFRESH_TOKEN]')
    .replace(/GOCSPX-[A-Za-z0-9._-]+/g, '[REDACTED_SECRET]')
    .slice(0, 500);
}

async function getBusinessGmailAccessToken(forceRefresh = false): Promise<string> {
  if (customTokenProvider) {
    return customTokenProvider(forceRefresh);
  }
  if (!forceRefresh && cachedToken && Date.now() < cachedToken.expiresAtMs - 30_000) {
    return cachedToken.value;
  }

  const oauthClient = new OAuth2Client(env.gmailClientId, env.gmailClientSecret);
  oauthClient.setCredentials({ refresh_token: env.gmailRefreshToken });
  const tokenResponse = await oauthClient.getAccessToken();
  const accessToken =
    typeof tokenResponse === 'string' ? tokenResponse : tokenResponse?.token || '';
  if (!accessToken) {
    throw new Error('Failed to refresh Gmail OAuth access token.');
  }

  const expiry = oauthClient.credentials.expiry_date || Date.now() + 50 * 60 * 1000;
  cachedToken = { value: accessToken, expiresAtMs: expiry };
  return accessToken;
}

export async function sendGmailMessage(
  params: SendGmailMessageParams,
): Promise<SendGmailMessageResult> {
  if (!isGmailConfigured()) {
    return {
      ok: false,
      errorCode: 'GMAIL_NOT_CONFIGURED',
      error:
        'Awaiting Gmail API credentials (GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET, GMAIL_REFRESH_TOKEN, GMAIL_SENDER_EMAIL).',
    };
  }

  const fromHeader = `${sanitizeHeaderValue(env.businessName)} <${sanitizeHeaderValue(env.gmailSenderEmail)}>`;
  const raw = buildRawMimeMessage({
    from: fromHeader,
    to: params.to,
    subject: params.subject,
    html: params.html,
    text: params.text,
    attachments: params.attachments,
  });

  const fetchImpl = customFetch ?? globalThis.fetch;

  const attemptSend = async (forceRefresh: boolean) => {
    const accessToken = await getBusinessGmailAccessToken(forceRefresh);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const response = await fetchImpl(
        'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ raw }),
          signal: controller.signal,
        },
      );
      const data = (await response.json().catch(() => ({}))) as {
        id?: string;
        error?: { code?: number; status?: string; message?: string };
      };
      return { response, data };
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    let { response, data } = await attemptSend(false);
    // Retry once with a freshly refreshed access token if Gmail returned 401
    if (response.status === 401) {
      cachedToken = null;
      ({ response, data } = await attemptSend(true));
    }

    if (!response.ok || !data.id) {
      const msg =
        data.error?.message || `Gmail API request failed with HTTP ${response.status}.`;
      return {
        ok: false,
        errorCode: data.error?.status || `HTTP_${response.status}`,
        error: redactErrorText(msg),
      };
    }

    return {
      ok: true,
      messageId: data.id,
    };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const revoked = /invalid_grant|revoked|unauthorized_client/i.test(rawMsg);
    return {
      ok: false,
      errorCode: revoked ? 'GMAIL_OAUTH_REVOKED' : 'GMAIL_TRANSPORT_ERROR',
      error: redactErrorText(
        revoked
          ? 'Gmail OAuth refresh token was revoked or expired; re-authorize the business Gmail account.'
          : rawMsg,
      ),
    };
  }
}
