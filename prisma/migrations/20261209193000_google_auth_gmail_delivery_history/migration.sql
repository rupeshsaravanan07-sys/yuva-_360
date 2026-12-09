-- Additive migration: Google Authentication, Email Verification, Order Status History, and Gmail Notification Logs
-- Safe for existing Neon Cloud PostgreSQL production data (no destructive drops or resets).

ALTER TABLE "User"
  ADD COLUMN IF NOT EXISTS "googleId" TEXT,
  ADD COLUMN IF NOT EXISTS "emailVerifiedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "emailVerifyTokenHash" TEXT,
  ADD COLUMN IF NOT EXISTS "emailVerifyTokenExpiresAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "User_googleId_key" ON "User"("googleId");
CREATE INDEX IF NOT EXISTS "User_googleId_idx" ON "User"("googleId");

CREATE TABLE IF NOT EXISTS "OrderStatusHistory" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "previousStatus" TEXT,
  "newStatus" TEXT NOT NULL,
  "changedByRole" TEXT NOT NULL DEFAULT 'SYSTEM',
  "changedByEmail" TEXT,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "OrderStatusHistory_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "OrderStatusHistory_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "OrderStatusHistory_orderId_createdAt_idx" ON "OrderStatusHistory"("orderId", "createdAt");

CREATE TABLE IF NOT EXISTS "EmailNotificationLog" (
  "id" TEXT NOT NULL,
  "customerId" TEXT,
  "orderId" TEXT,
  "recipientEmail" TEXT NOT NULL,
  "recipientRole" TEXT NOT NULL,
  "notificationType" TEXT NOT NULL,
  "idempotencyKey" TEXT,
  "subject" TEXT NOT NULL,
  "deliveryStatus" TEXT NOT NULL DEFAULT 'PENDING',
  "gmailMessageId" TEXT,
  "attemptCount" INTEGER NOT NULL DEFAULT 0,
  "lastAttemptAt" TIMESTAMP(3),
  "errorDetails" TEXT,
  "hasAttachment" BOOLEAN NOT NULL DEFAULT false,
  "payloadJson" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "EmailNotificationLog_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "EmailNotificationLog_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "EmailNotificationLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "EmailNotificationLog_idempotencyKey_key" ON "EmailNotificationLog"("idempotencyKey");
CREATE INDEX IF NOT EXISTS "EmailNotificationLog_orderId_notificationType_idx" ON "EmailNotificationLog"("orderId", "notificationType");
CREATE INDEX IF NOT EXISTS "EmailNotificationLog_deliveryStatus_createdAt_idx" ON "EmailNotificationLog"("deliveryStatus", "createdAt");
CREATE INDEX IF NOT EXISTS "EmailNotificationLog_customerId_idx" ON "EmailNotificationLog"("customerId");
