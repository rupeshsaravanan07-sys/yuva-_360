import crypto from 'crypto';
import { OAuth2Client } from 'google-auth-library';
import { env, getGoogleCallbackUrl, isGoogleAuthConfigured } from '../config/env';

export interface VerifiedGoogleIdentity {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

export type GoogleCodeExchangeFn = (code: string) => Promise<VerifiedGoogleIdentity>;
export type GoogleIdTokenVerifyFn = (idToken: string) => Promise<VerifiedGoogleIdentity>;

let customCodeExchangeFn: GoogleCodeExchangeFn | undefined;
let customIdTokenVerifyFn: GoogleIdTokenVerifyFn | undefined;

export function setGoogleCodeExchangeImplementation(fn?: GoogleCodeExchangeFn) {
  customCodeExchangeFn = fn;
}

export function setGoogleIdTokenVerifyImplementation(fn?: GoogleIdTokenVerifyFn) {
  customIdTokenVerifyFn = fn;
}

export function buildGoogleOAuthAuthorizeUrl(state: string): string {
  const client = new OAuth2Client(
    env.googleClientId,
    env.googleClientSecret,
    getGoogleCallbackUrl(),
  );
  return client.generateAuthUrl({
    access_type: 'online',
    scope: ['openid', 'email', 'profile'],
    include_granted_scopes: false,
    prompt: 'select_account',
    state,
  });
}

export async function verifyGoogleIdToken(idToken: string): Promise<VerifiedGoogleIdentity> {
  if (customIdTokenVerifyFn) {
    return customIdTokenVerifyFn(idToken);
  }
  if (!isGoogleAuthConfigured()) {
    throw new Error('Google authentication is not configured.');
  }
  const client = new OAuth2Client(env.googleClientId);
  const ticket = await client.verifyIdToken({
    idToken,
    audience: env.googleClientId,
  });
  const payload = ticket.getPayload();
  if (!payload || !payload.sub || !payload.email) {
    throw new Error('Google identity token is missing required claims.');
  }
  if (!payload.email_verified) {
    throw new Error('Google account email address is not verified.');
  }
  return {
    sub: payload.sub,
    email: payload.email.trim().toLowerCase(),
    emailVerified: Boolean(payload.email_verified),
    name: payload.name?.trim() || payload.email.split('@')[0],
  };
}

export async function exchangeGoogleAuthCode(code: string): Promise<VerifiedGoogleIdentity> {
  if (customCodeExchangeFn) {
    return customCodeExchangeFn(code);
  }
  if (!isGoogleAuthConfigured()) {
    throw new Error('Google authentication is not configured.');
  }
  const client = new OAuth2Client(
    env.googleClientId,
    env.googleClientSecret,
    getGoogleCallbackUrl(),
  );
  const { tokens } = await client.getToken(code);
  if (!tokens.id_token) {
    throw new Error('Google OAuth response did not include an ID token.');
  }
  return verifyGoogleIdToken(tokens.id_token);
}

function signScopedPayload(payload: Record<string, unknown>, ttlSeconds: number): string {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const encoded = Buffer.from(JSON.stringify({ ...payload, exp }), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', env.jwtSecret)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyScopedPayload<T extends Record<string, unknown>>(
  token: string,
  expectedPurpose: string,
): T | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', env.jwtSecret)
    .update(encoded)
    .digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as T & {
      exp?: number;
      purpose?: string;
    };
    if (parsed.purpose !== expectedPurpose) return null;
    if (!parsed.exp || parsed.exp < Math.floor(Date.now() / 1000)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function createGoogleOAuthStateToken(params: {
  redirect: string;
  popup: boolean;
}): { nonce: string; signedState: string } {
  const nonce = crypto.randomBytes(16).toString('hex');
  const signedState = signScopedPayload(
    {
      purpose: 'google_oauth_state',
      nonce,
      redirect: params.redirect,
      popup: params.popup,
    },
    600,
  );
  return { nonce, signedState };
}

export function verifyGoogleOAuthStateToken(
  signedState: string,
  expectedNonceCookie: string,
): { redirect: string; popup: boolean } | null {
  const parsed = verifyScopedPayload<{
    nonce?: string;
    redirect?: string;
    popup?: boolean;
  }>(signedState, 'google_oauth_state');
  if (!parsed?.nonce || !expectedNonceCookie) return null;
  const a = Buffer.from(parsed.nonce, 'utf8');
  const b = Buffer.from(expectedNonceCookie, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  const safeRedirect =
    typeof parsed.redirect === 'string' &&
    parsed.redirect.startsWith('/') &&
    !parsed.redirect.startsWith('//')
      ? parsed.redirect
      : '/';
  return { redirect: safeRedirect, popup: Boolean(parsed.popup) };
}

export function createGoogleLinkToken(params: {
  userId: string;
  googleSub: string;
  email: string;
  redirect: string;
}): string {
  return signScopedPayload(
    {
      purpose: 'google_account_link',
      userId: params.userId,
      googleSub: params.googleSub,
      email: params.email,
      redirect: params.redirect,
    },
    900,
  );
}

export function verifyGoogleLinkToken(token: string): {
  userId: string;
  googleSub: string;
  email: string;
  redirect: string;
} | null {
  const parsed = verifyScopedPayload<{
    userId?: string;
    googleSub?: string;
    email?: string;
    redirect?: string;
  }>(token, 'google_account_link');
  if (!parsed?.userId || !parsed.googleSub || !parsed.email) return null;
  return {
    userId: parsed.userId,
    googleSub: parsed.googleSub,
    email: parsed.email,
    redirect:
      typeof parsed.redirect === 'string' &&
      parsed.redirect.startsWith('/') &&
      !parsed.redirect.startsWith('//')
        ? parsed.redirect
        : '/account',
  };
}

export function createGoogleEmailLinkToken(params: {
  userId: string;
  googleSub: string;
  email: string;
}): string {
  return signScopedPayload(
    {
      purpose: 'google_email_link',
      userId: params.userId,
      googleSub: params.googleSub,
      email: params.email,
    },
    900,
  );
}

export function verifyGoogleEmailLinkToken(token: string): {
  userId: string;
  googleSub: string;
  email: string;
} | null {
  const parsed = verifyScopedPayload<{
    userId?: string;
    googleSub?: string;
    email?: string;
  }>(token, 'google_email_link');
  if (!parsed?.userId || !parsed.googleSub || !parsed.email) return null;
  return {
    userId: parsed.userId,
    googleSub: parsed.googleSub,
    email: parsed.email,
  };
}
