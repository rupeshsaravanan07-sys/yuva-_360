ALTER TABLE "Payment"
ADD COLUMN "razorpayMode" TEXT NOT NULL DEFAULT 'test';

CREATE TABLE "RazorpayWebhookEvent" (
    "id" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RazorpayWebhookEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "RazorpayWebhookEvent_orderId_createdAt_idx"
ON "RazorpayWebhookEvent"("orderId", "createdAt");

ALTER TABLE "RazorpayWebhookEvent"
ADD CONSTRAINT "RazorpayWebhookEvent_orderId_fkey"
FOREIGN KEY ("orderId") REFERENCES "Order"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
