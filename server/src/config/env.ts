import dotenv from 'dotenv';
import {
  resolveRazorpayModeConfiguration,
  selectRazorpayWebhookSecret,
} from './razorpayConfig';

dotenv.config();

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret || jwtSecret.length < 16) {
  throw new Error('JWT_SECRET environment variable must be set (minimum 16 characters).');
}

export const env = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  frontendUrl:
    process.env.FRONTEND_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    'http://localhost:5173',
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  isProd: process.env.NODE_ENV === 'production',
  razorpayKeyId: process.env.RAZORPAY_KEY_ID?.trim() || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET?.trim() || '',
  razorpayMode: process.env.RAZORPAY_MODE?.trim() || 'test',
  razorpayTestWebhookSecret: process.env.RAZORPAY_TEST_WEBHOOK_SECRET?.trim() || '',
  razorpayLiveWebhookSecret: process.env.RAZORPAY_LIVE_WEBHOOK_SECRET?.trim() || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET?.trim() || '',
  whatsappAccessToken: process.env.WHATSAPP_ACCESS_TOKEN?.trim() || '',
  whatsappPhoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() || '',
  whatsappBusinessAccountId: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() || '',
  whatsappWebhookVerifyToken: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN?.trim() || '',
  whatsappAppSecret: process.env.WHATSAPP_APP_SECRET?.trim() || '',
  ownerWhatsappNumber: process.env.OWNER_WHATSAPP_NUMBER?.trim() || '',
  smsProvider: (process.env.SMS_PROVIDER?.trim().toLowerCase() || '') as
    | ''
    | 'msg91'
    | 'fast2sms'
    | 'twilio',
  smsApiKey: process.env.SMS_API_KEY?.trim() || '',
  smsTemplateId: process.env.SMS_TEMPLATE_ID?.trim() || '',
  smsSenderId: process.env.SMS_SENDER_ID?.trim() || '',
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

export function isWhatsAppConfigured(): boolean {
  return Boolean(env.whatsappAccessToken && env.whatsappPhoneNumberId);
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
