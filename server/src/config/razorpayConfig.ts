export type RazorpayMode = 'test' | 'live';

export interface RazorpayModeConfiguration {
  mode: RazorpayMode | null;
  configured: boolean;
}

export function selectRazorpayWebhookSecret(
  mode: RazorpayMode | null,
  testSecret: string,
  liveSecret: string,
  legacySecret: string,
): string {
  if (mode === 'test') return testSecret;
  if (mode === 'live') return liveSecret || legacySecret;
  return '';
}

export function resolveRazorpayModeConfiguration(
  modeValue: string | undefined,
  keyId: string,
  keySecret: string,
): RazorpayModeConfiguration {
  const rawMode = modeValue?.trim().toLowerCase() || 'test';
  const mode = rawMode === 'test' || rawMode === 'live' ? rawMode : null;
  const expectedPrefix = mode === 'live' ? 'rzp_live_' : 'rzp_test_';

  return {
    mode,
    configured: Boolean(mode && keyId && keySecret && keyId.startsWith(expectedPrefix)),
  };
}
