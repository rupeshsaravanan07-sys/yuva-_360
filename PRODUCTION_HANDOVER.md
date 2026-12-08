# Yuva360 Sports Club — Production Handover & Operations Guide

> **Deployment Status:** Staging / Pre-Production Verified Locally (Public Preview via Cloudflare Tunnel). Live production cutover awaits client-provided domain, database hosting, Razorpay, and Meta WhatsApp Cloud API credentials.

---

## 1. Environment URLs & Portals

- **Customer Storefront:** Production URL (`FRONTEND_URL`, pending custom domain) | Current preview: Cloudflare Tunnel -> `http://localhost:5173/`
- **Admin Portal:** `/admin/login` and `/admin` (`https://<your-domain>/admin/login`)
- **Backend API Health Check:** `GET /api/health`
- **Public Admin Registration:** Disabled intentionally (`POST /api/admin/auth/register` does not exist). Super Admins are created securely via CLI only:
  ```bash
  npm run admin:create <email> <password> "<Full Name>"
  ```

---

## 2. Technology Stack

- **Frontend:** React 19, TypeScript, Vite 6, Tailwind CSS v4, GSAP, Three.js, React Router v7, Lucide Icons
- **Backend:** Node.js + Express 5 (`TypeScript` compiled to CommonJS `dist-server/`), Helmet, CORS, Express Rate Limit, Zod validation, Multer image uploads, `bcryptjs`, JWT (`HttpOnly` cookies + Bearer token support)
- **Database & ORM:** Prisma ORM (`6.19.3`) — SQLite for local/dev (`prisma/dev.db`), ready for PostgreSQL in production
- **Integrations & Documents:** Razorpay Node SDK (`razorpay`), Meta WhatsApp Cloud API (`v21.0`), `pdfkit` PDF invoice generator
- **Testing:** Vitest 5 + Supertest (`6` automated integration suites)

---

## 3. Database Structure (`prisma/schema.prisma`)

All 23 relational models:
1. `User`, `Address`, `PasswordResetToken` (Customers, Tamil Nadu addresses, reset tokens)
2. `ProductCategory`, `Product`, `ProductImage`, `ProductVariant`, `Inventory`, `StockMovementHistory`
3. `Cart`, `CartItem`, `ProductReview`
4. `Order`, `OrderItem`, `Payment`, `DeliveryPincodeRate`, `Invoice`
5. `ReturnRequest`, `Refund`, `Exchange`, `ReturnPolicy`
6. `WhatsappNotificationLog`, `AdminUser`, `DeliveryAssignment` *(legacy table retained for DB compatibility; Delivery Staff Portal routes & UI removed per client request)*

---

## 4. API Documentation Summary

### Public & Customer Endpoints
- `GET /api/health` — Database & integration configuration check
- `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`
- `GET/PATCH /api/profile`, `GET/POST/PATCH/DELETE /api/profile/addresses`, `GET /api/profile/orders`
- `GET /api/categories`, `GET /api/products`, `GET /api/products/:slug`, `POST /api/products/:id/reviews`
- `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:id`, `DELETE /api/cart/items/:id`
- `GET /api/pincodes/check?pincode=...`, `POST /api/checkout/preview`, `POST /api/checkout/cod`, `GET /api/checkout/config`
- `POST /api/checkout/razorpay/create-order`, `POST /api/checkout/razorpay/verify`, `POST /api/checkout/razorpay/failure`, `POST /api/checkout/razorpay/webhook`
- `GET /api/orders`, `GET /api/orders/:id`, `GET /api/orders/:id/invoice/pdf`, `POST /api/orders/:id/cancel`
- `GET /api/returns/policy`, `GET /api/returns`, `POST /api/returns`, `POST /api/returns/upload-evidence`
- `GET /api/whatsapp/webhook`, `POST /api/whatsapp/webhook`

### Admin Endpoints (`requireAdminAuth(['SUPER_ADMIN', 'ADMIN'])`)
- `POST /api/admin/auth/login`, `POST /api/admin/auth/logout`, `GET /api/admin/auth/me`
- `GET /api/admin/dashboard`, `GET /api/admin/reports`, `GET /api/admin/customers`
- `GET/POST /api/admin/categories`, `GET/POST/PATCH/DELETE /api/admin/products`, `POST /api/admin/products/upload-images`
- `GET/PATCH /api/admin/inventory`, `GET /api/admin/inventory/:id/history`
- `GET /api/admin/orders`, `GET /api/admin/orders/:id`, `PATCH /api/admin/orders/:id/status`, `GET /api/admin/orders/:id/invoice/pdf`
- `GET/POST/PATCH /api/admin/pincodes`
- `GET/PUT /api/admin/return-policy`, `GET /api/admin/returns`, `PATCH /api/admin/returns/:id/decision`, `POST /api/admin/refunds/:refundId/settle`, `PATCH /api/admin/exchanges/:exchangeId/status`
- `POST /api/admin/reminders/run`, `GET /api/admin/whatsapp-logs`, `POST /api/admin/whatsapp-logs/:id/retry`

---

## 5. Environment Variables (`.env.example`)

- **Core:** `DATABASE_URL`, `DIRECT_URL`, `PORT`, `NODE_ENV`, `FRONTEND_URL`, `JWT_SECRET`, `JWT_EXPIRES_IN`
- **Razorpay:** `RAZORPAY_MODE` (`test` by default), `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_TEST_WEBHOOK_SECRET`, `RAZORPAY_LIVE_WEBHOOK_SECRET` (`RAZORPAY_WEBHOOK_SECRET` is a Live-only legacy fallback; Test Mode never uses it)
- **Meta WhatsApp Cloud API:** `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_BUSINESS_ACCOUNT_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, `OWNER_WHATSAPP_NUMBER`
- **Business & Invoice:** `BUSINESS_NAME`, `BUSINESS_ADDRESS`, `BUSINESS_CONTACT`, `BUSINESS_GSTIN`

---

## 6. Deployment & Integration Setup

### A. Build & Run Unified Production Server
1. Fill `.env` with production secrets (`NODE_ENV="production"`, HTTPS `FRONTEND_URL`, 64-char `JWT_SECRET`).
2. Run preflight audit: `npm run preflight`
3. Build frontend + backend: `npm run build:all`
4. Apply DB migrations & seed base categories/TN PIN codes:
   ```bash
   npm run db:migrate:deploy
   npm run db:seed
   npm run admin:create owner@yourdomain.com "<StrongPassword>" "Store Owner"
   ```
5. Start production server (serves API + static `dist/` SPA + `/uploads`):
   ```bash
   npm start
   ```
   *(Or deploy via the included `Dockerfile` on any container platform.)*

### B. PostgreSQL Switch (When Moving Off Local SQLite)
1. Configure `DATABASE_URL` for the application connection and `DIRECT_URL` for direct PostgreSQL connections used by Prisma migrations.
2. Ensure both URLs point to the same managed PostgreSQL database, then deploy migrations with `npx prisma migrate deploy`.

### C. Razorpay & WhatsApp Setup
- **Razorpay:** Set `RAZORPAY_MODE=test` locally with Test API keys and a Test webhook secret, or `RAZORPAY_MODE=live` with Live API keys and a Live webhook secret. The key prefix must match the selected mode. Configure separate Test and Live webhook endpoints to `https://<your-domain>/api/checkout/razorpay/webhook`, selecting `payment.captured`, `payment.failed`, and `order.paid`; store their secrets in `RAZORPAY_TEST_WEBHOOK_SECRET` and `RAZORPAY_LIVE_WEBHOOK_SECRET` respectively. The legacy `RAZORPAY_WEBHOOK_SECRET` is accepted only as a Live fallback. The frontend receives only the public Key ID from the backend.
- **Meta WhatsApp Manager:** Set webhook URL to `https://<your-domain>/api/whatsapp/webhook` with `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, subscribe to `messages`, approve `.en` templates referenced in `server/src/services/whatsappService.ts` and `server/src/services/reminderService.ts`, and restart the server.

---

## 7. Backup & Recovery

- **SQLite / Automated Local Backup:**
  ```bash
  npm run backup:db
  ```
  Writes a checkpointed snapshot to `storage/backups/apex-arena-YYYY-MM-DDTHH-MM-SS.db` (keeps the latest 14 copies).
- **PostgreSQL Production Backup & Restore:**
  ```bash
  pg_dump "$DATABASE_URL" --no-owner --format=plain > backup.sql
  psql "$DATABASE_URL" < backup.sql
  ```

---

## 8. Remaining Pre-Launch Items (Pending Client Credentials)

1. Before enabling Live payments, configure `RAZORPAY_MODE=live`, matching Live API keys, and `RAZORPAY_LIVE_WEBHOOK_SECRET`; verify the live webhook and test the complete checkout without exposing secrets. Keep Test credentials and `RAZORPAY_TEST_WEBHOOK_SECRET` separate.
2. Provide Meta WhatsApp Cloud API credentials & approve templates (`WHATSAPP_*`, `OWNER_WHATSAPP_NUMBER`).
3. Configure final store Return Policy (`returnWindowDays`, `refundPercentage`) in **Admin → Returns**.
4. Upload product catalogue photos, prices, and stock in **Admin → Products**, plus your `BUSINESS_*` invoice details in `.env`.
5. Provision production domain, TLS/HTTPS, and PostgreSQL hosting (`DATABASE_URL`), then re-run `npm run preflight` and end-to-end live checkout tests before public launch.
