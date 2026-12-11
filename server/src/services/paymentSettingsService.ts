import { prisma } from '../lib/prisma';

export interface StorePaymentSettingsDto {
  id: string;
  codEnabled: boolean;
  updatedByEmail: string | null;
  updatedAt: string | null;
}

export class PaymentSettingsUnavailableError extends Error {
  statusCode = 503;
  code = 'PAYMENT_SETTINGS_UNAVAILABLE';

  constructor(message = 'Unable to verify Cash on Delivery availability right now.') {
    super(message);
  }
}

export async function getStorePaymentSettings(): Promise<StorePaymentSettingsDto> {
  try {
    const row = await prisma.storePaymentSettings.findUnique({
      where: { id: 'default' },
    });

    if (!row) {
      // Query succeeded cleanly before initial row creation; preserve initial COD default.
      return {
        id: 'default',
        codEnabled: true,
        updatedByEmail: null,
        updatedAt: null,
      };
    }

    return {
      id: row.id,
      codEnabled: row.codEnabled,
      updatedByEmail: row.updatedByEmail,
      updatedAt: row.updatedAt.toISOString(),
    };
  } catch (err) {
    console.error('Store payment settings lookup error:', err);
    // Fail closed so DB errors can never accidentally enable COD.
    throw new PaymentSettingsUnavailableError();
  }
}

export async function updateStorePaymentSettings(params: {
  codEnabled: boolean;
  updatedByEmail: string;
}): Promise<StorePaymentSettingsDto> {
  const row = await prisma.storePaymentSettings.upsert({
    where: { id: 'default' },
    update: {
      codEnabled: params.codEnabled,
      updatedByEmail: params.updatedByEmail,
    },
    create: {
      id: 'default',
      codEnabled: params.codEnabled,
      updatedByEmail: params.updatedByEmail,
    },
  });

  return {
    id: row.id,
    codEnabled: row.codEnabled,
    updatedByEmail: row.updatedByEmail,
    updatedAt: row.updatedAt.toISOString(),
  };
}
