-- Additive migration: Persistent Admin Token Revocation
-- Safe for existing Neon Cloud PostgreSQL production data (non-destructive; sets default tokenVersion = 0 on existing AdminUser rows).

ALTER TABLE "AdminUser"
  ADD COLUMN IF NOT EXISTS "tokenVersion" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "RevokedAdminToken" (
  "tokenKey" TEXT NOT NULL,
  "adminId" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "RevokedAdminToken_pkey" PRIMARY KEY ("tokenKey"),
  CONSTRAINT "RevokedAdminToken_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "AdminUser"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "RevokedAdminToken_adminId_idx" ON "RevokedAdminToken"("adminId");
CREATE INDEX IF NOT EXISTS "RevokedAdminToken_expiresAt_idx" ON "RevokedAdminToken"("expiresAt");
