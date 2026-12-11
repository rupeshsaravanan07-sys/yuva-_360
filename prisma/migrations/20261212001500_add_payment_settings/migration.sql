-- Additive migration: Admin-controlled Store Payment Settings (COD availability)
-- Safe for existing Neon Cloud PostgreSQL production data (preserves current COD availability = true).

CREATE TABLE IF NOT EXISTS "StorePaymentSettings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "codEnabled" BOOLEAN NOT NULL DEFAULT true,
  "updatedByEmail" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "StorePaymentSettings_pkey" PRIMARY KEY ("id")
);

INSERT INTO "StorePaymentSettings" ("id", "codEnabled", "updatedAt")
VALUES ('default', true, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
