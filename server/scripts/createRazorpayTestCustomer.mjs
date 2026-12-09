import 'dotenv/config';
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

function getIsolatedTestDatabaseUrl() {
  const rawUrl = process.env.TEST_DATABASE_URL;
  if (!rawUrl) {
    throw new Error('Set TEST_DATABASE_URL to a disposable local Razorpay test database.');
  }

  const url = new URL(rawUrl);
  const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
  const database = url.pathname.replace(/^\/+/, '');
  if (
    url.protocol !== 'postgresql:' ||
    !localHosts.has(url.hostname) ||
    !database.includes('razorpay_test')
  ) {
    throw new Error('Refusing to write: TEST_DATABASE_URL must target a local razorpay_test database.');
  }

  return rawUrl;
}

function assertTestMode() {
  const mode = process.env.RAZORPAY_MODE?.trim().toLowerCase() || 'test';
  const keyId = process.env.RAZORPAY_KEY_ID?.trim() || '';
  if (mode !== 'test' || !keyId.startsWith('rzp_test_')) {
    throw new Error('Refusing to create test fixtures unless Razorpay is configured for Test Mode.');
  }
}

assertTestMode();
const databaseUrl = getIsolatedTestDatabaseUrl();
const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

try {
  const marker = crypto.randomBytes(8).toString('hex');
  const email = `rzp-test-${marker}@example.invalid`;
  const password = crypto.randomBytes(18).toString('base64url');
  const categorySlug = `rzp-test-category-${marker}`;
  const productSlug = `rzp-test-product-${marker}`;
  const passwordHash = await bcrypt.hash(password, 12);

  const created = await prisma.$transaction(async (tx) => {
    const category = await tx.productCategory.create({
      data: {
        slug: categorySlug,
        name: `Temporary Razorpay Test Category ${marker}`,
      },
    });

    const product = await tx.product.create({
      data: {
        categoryId: category.id,
        slug: productSlug,
        name: `Temporary Razorpay Test Product ${marker}`,
        brand: 'TEST FIXTURE',
        shortDescription: 'Temporary local checkout fixture',
        description: 'Disposable product for local Razorpay Test Mode checkout testing.',
        price: 1000,
        originalPrice: 1000,
        variants: {
          create: {
            label: 'Standard',
            sizeOrWeight: 'One size',
            colorName: 'Test',
          },
        },
      },
      include: { variants: true },
    });

    await tx.inventory.create({
      data: {
        productId: product.id,
        variantId: product.variants[0].id,
        currentStock: 3,
      },
    });

    await tx.deliveryPincodeRate.createMany({
      data: [
        {
          id: 'razorpay-test-pincode-600001',
          pincode: '600001',
          district: 'Chennai',
          area: 'Temporary local checkout fixture',
          deliveryCharge: 49,
          estimatedDaysMin: 1,
          estimatedDaysMax: 2,
          codAvailable: true,
          serviceable: true,
        },
      ],
      skipDuplicates: true,
    });

    const user = await tx.user.create({
      data: {
        fullName: `Temporary Razorpay Test Customer ${marker}`,
        email,
        phone: null,
        passwordHash,
        cart: { create: {} },
      },
      select: { id: true },
    });

    return { user, product };
  });

  console.log('Created disposable Test Mode fixtures in the isolated local database.');
  console.log(`Customer email: ${email}`);
  console.log(`Temporary password: ${password}`);
  console.log(`Test product: ${created.product.name}`);
  console.log('Sign in using “Use email & password”; this account has no phone-verification claim.');
} finally {
  await prisma.$disconnect();
}
