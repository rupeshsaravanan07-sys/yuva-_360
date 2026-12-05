import { env, isSmsConfigured } from '../config/env';

export type SmsFetchLike = typeof fetch;

let customSmsFetch: SmsFetchLike | undefined;

export function setSmsFetchImplementation(fn?: SmsFetchLike) {
  customSmsFetch = fn;
}

/**
 * Dispatches a 6-digit login/signup OTP via the configured Indian/global SMS provider:
 * - MSG91 OTP API v5 (SMS_PROVIDER=msg91)
 * - Fast2SMS OTP route (SMS_PROVIDER=fast2sms)
 * - Twilio Programmable Messaging (SMS_PROVIDER=twilio)
 */
export async function sendOtpSms(
  phone10Digits: string,
  otp: string,
): Promise<{ ok: true; provider: string } | { ok: false; error: string }> {
  if (!isSmsConfigured()) {
    return { ok: false, error: 'SMS provider is not configured.' };
  }

  const fetchImpl = customSmsFetch ?? globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);

  try {
    if (env.smsProvider === 'msg91') {
      const url = `https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(
        env.smsTemplateId,
      )}&mobile=91${phone10Digits}&otp=${encodeURIComponent(otp)}`;

      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          authkey: env.smsApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...(env.smsSenderId ? { sender: env.smsSenderId } : {}),
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, error: `MSG91 error HTTP ${res.status}: ${text}` };
      }
      return { ok: true, provider: 'msg91' };
    }

    if (env.smsProvider === 'fast2sms') {
      const res = await fetchImpl('https://www.fast2sms.com/dev/bulkV2', {
        method: 'POST',
        headers: {
          authorization: env.smsApiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          route: 'otp',
          variables_values: otp,
          numbers: phone10Digits,
        }),
        signal: controller.signal,
      });
      const data = (await res.json().catch(() => ({}))) as { return?: boolean; message?: string };
      if (!res.ok || data.return === false) {
        return {
          ok: false,
          error: data.message || `Fast2SMS error HTTP ${res.status}`,
        };
      }
      return { ok: true, provider: 'fast2sms' };
    }

    if (env.smsProvider === 'twilio') {
      const url = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
        env.twilioAccountSid,
      )}/Messages.json`;
      const auth = Buffer.from(`${env.twilioAccountSid}:${env.twilioAuthToken}`).toString('base64');
      const form = new URLSearchParams({
        To: `+91${phone10Digits}`,
        From: env.twilioFromNumber,
        Body: `${env.businessName}: Your verification OTP is ${otp}. Valid for 10 minutes.`,
      });
      const res = await fetchImpl(url, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: form.toString(),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        return { ok: false, error: `Twilio error HTTP ${res.status}: ${text}` };
      }
      return { ok: true, provider: 'twilio' };
    }

    return { ok: false, error: `Unsupported SMS_PROVIDER: ${env.smsProvider}` };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'SMS API network error',
    };
  } finally {
    clearTimeout(timer);
  }
}
