-- CreateTable
CREATE TABLE "ReturnPolicy" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'default',
    "returnsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "allowRefund" BOOLEAN NOT NULL DEFAULT true,
    "allowExchange" BOOLEAN NOT NULL DEFAULT true,
    "returnWindowDays" INTEGER,
    "refundPercentage" INTEGER,
    "requireEvidenceImages" BOOLEAN NOT NULL DEFAULT false,
    "policySummary" TEXT NOT NULL DEFAULT 'Return, refund, and exchange requests are subject to administrator-configured store policy.',
    "updatedAt" DATETIME NOT NULL
);
