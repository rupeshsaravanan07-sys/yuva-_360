import dotenv from 'dotenv';
import {
  resolveRazorpayModeConfiguration,
  selectRazorpayWebhookSecret,
} from './razorpayConfig';

dotenv.config();

const jwtSecret =
  process.env.JWT_SECRET?.trim() || process.env.SESSION_SECRET?.trim();
if (!jwtSecret || jwtSecret.length < 16) {
  throw new Error(
    'JWT_SECRET (or SESSION_SECRET) environment variable must be set (minimum 16 characters).',
  );
}

export const env = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  frontendUrl:
    process.env.FRONTEND_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    'http://localhost:5173',
  backendUrl:
    process.env.BACKEND_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    `http://localhost:${Number(process.env.PORT || 4000)}`,
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  isProd: process.env.NODE_ENV === 'production',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID?.trim() || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET?.trim() || '',
  razorpayMode: process.env.RAZORPAY_MODE?.trim() || 'test',
  razorpayTestWebhookSecret: process.env.RAZORPAY_TEST_WEBHOOK_SECRET?.trim() || '',
  razorpayLiveWebhookSecret: process.env.RAZORPAY_LIVE_WEBHOOK_SECRET?.trim() || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || '',
  googleClientId: process.env.GOOGLE_CLIENT_ID?.trim() || '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET?.trim() || '',
  googleCallbackUrl: process.env.GOOGLE_CALLBACK_URL?.trim() || '',
  resendApiKey: process.env.RESEND_API_KEY?.trim() || '',
  resendFromEmail: process.env.RESEND_FROM_EMAIL?.trim() || '',
  businessOwnerEmail: process.env.BUSINESS_OWNER_EMAIL?.trim() || '',
  cloudinaryCloudName: process.env.CLOUDINARY_CLOUD_NAME?.trim() || '',
  cloudinaryApiKey: process.env.CLOUDINARY_API_KEY?.trim() || '',
  cloudinaryApiSecret: process.env.CLOUDINARY_API_SECRET?.trim() || '',
  smsProvider: process.env.SMS_PROVIDER?.trim().toLowerCase() || '',
  smsApiKey: process.env.SMS_API_KEY?.trim() || '',
  smsTemplateId: process.env.SMS_TEMPLATE_ID?.trim() || '',
  smsSenderId: process.env.SMS_SENDER_ID?.trim() || 'YUVA360',
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID?.trim() || '',
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN?.trim() || '',
  twilioFromNumber: process.env.TWILIO_FROM_NUMBER?.trim() || '',
  businessName: process.env.BUSINESS_NAME?.trim() || 'Yuva360 Sports Club',
  businessAddress:
    process.env.BUSINESS_ADDRESS?.trim() ||
    'No. 42, Mount Road, Guindy, Chennai, Tamil Nadu 600032',
  businessContact:
    process.env.BUSINESS_CONTACT?.trim() || 'support@yuva360sports.in | +91 98400 00000',
  businessGstin: process.env.BUSINESS_GSTIN?.trim() || '',
};

export function isRazorpayConfigured(): boolean {
  return resolveRazorpayModeConfiguration(
    env.razorpayMode,
    env.razorpayKeyId,
    env.razorpayKeySecret,
  ).configured;
}

export function getRazorpayMode(): 'test' | 'live' | null {
  return resolveRazorpayModeConfiguration(
    env.razorpayMode,
    env.razorpayKeyId,
    env.razorpayKeySecret,
  ).mode;
}

export function getRazorpayWebhookSecret(): string {
  return selectRazorpayWebhookSecret(
    getRazorpayMode(),
    env.razorpayTestWebhookSecret,
    env.razorpayLiveWebhookSecret,
    env.razorpayWebhookSecret,
  );
}

export function isGoogleAuthConfigured(): boolean {
  return Boolean(env.googleClientId && env.googleClientSecret);
}

export function getGoogleCallbackUrl(): string {
  if (env.googleCallbackUrl) return env.googleCallbackUrl;
  const base = (env.backendUrl || env.frontendUrl || 'http://localhost:4000').replace(/\/+$/, '');
  return `${base}/api/auth/google/callback`;
}

export function isResendConfigured(): boolean {
  return Boolean(env.resendApiKey && env.resendFromEmail);
}

export function isCloudinaryConfigured(): boolean {
  return Boolean(
    env.cloudinaryCloudName &&
      env.cloudinaryApiKey &&
      env.cloudinaryApiSecret,
  );
}

export function isSmsConfigured(): boolean {
  if (env.smsProvider === 'msg91') {
    return Boolean(env.smsApiKey && env.smsTemplateId);
  }
  if (env.smsProvider === 'fast2sms') {
    return Boolean(env.smsApiKey);
  }
  if (env.smsProvider === 'twilio') {
    return Boolean(env.twilioAccountSid && env.twilioAuthToken && env.twilioFromNumber);
  }
  return false;
}
