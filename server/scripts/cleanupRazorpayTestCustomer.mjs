import 'dotenv/config';
import { PrismaClient } from '@prisma/client';

function getIsolatedTestDatabaseUrl() {
  const rawUrl = process.env.TEST_DATABASE_URL;
  if (!rawUrl) {
    throw new Error('Set TEST_DATABASE_URL to the same disposable local Razorpay test database.');
  }

  const url = new URL(rawUrl);
  const localHosts = new Set(['localhost', '127.0.0.1', '::1']);
  const database = url.pathname.replace(/^\/+/, '');
  if (
    url.protocol !== 'postgresql:' ||
    !localHosts.has(url.hostname) ||
    !database.includes('razorpay_test')
  ) {
    throw new Error('Refusing to delete: TEST_DATABASE_URL must target a local razorpay_test database.');
  }

  return rawUrl;
}

const email = process.argv[2]?.trim().toLowerCase();
if (!email || !/^rzp-test-[a-f0-9]{16}@example\.invalid$/.test(email)) {
  throw new Error('Pass the exact generated rzp-test-<marker>@example.invalid customer email.');
}

const databaseUrl = getIsolatedTestDatabaseUrl();
const marker = email.slice('rzp-test-'.length, -'@example.invalid'.length);
const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });

try {
  const user = await prisma.user.findUnique({
    where: { email },
    include: { _count: { select: { orders: true, reviews: true, returnRequests: true } } },
  });
  const product = await prisma.product.findUnique({
    where: { slug: `rzp-test-product-${marker}` },
    include: {
      _count: {
        select: {
          cartItems: true,
          orderItems: true,
          reviews: true,
          replacementExchanges: true,
          stockMovements: true,
        },
      },
    },
  });
  const category = await prisma.productCategory.findUnique({
    where: { slug: `rzp-test-category-${marker}` },
  });
  const externalCartItems = product
    ? await prisma.cartItem.count({
        where: { productId: product.id, cart: { userId: { not: user?.id ?? '' } } },
      })
    : 0;
  const otherCategoryProducts = category
    ? await prisma.product.count({
        where: { categoryId: category.id, slug: { not: `rzp-test-product-${marker}` } },
      })
    : 0;
  const addressesUsingFixturePin = await prisma.customerAddress.count({
    where: { pincode: '600001' },
  });

  if (!user || !user.fullName.startsWith(`Temporary Razorpay Test Customer ${marker}`)) {
    throw new Error('Refusing cleanup: exact temporary customer marker was not found.');
  }
  if (
    user.phone !== null ||
    !user.passwordHash ||
    user._count.orders > 0 ||
    user._count.reviews > 0 ||
    user._count.returnRequests > 0
  ) {
    throw new Error(
      'Cleanup stopped without deleting anything: customer has related records. Preserve order/payment records and review manually.',
    );
  }
  if (
    !product ||
    !product.name.endsWith(marker) ||
    product._count.orderItems > 0 ||
    externalCartItems > 0 ||
    product._count.reviews > 0 ||
    product._count.replacementExchanges > 0 ||
    product._count.stockMovements > 0
  ) {
    throw new Error(
      'Cleanup stopped without deleting anything: test product is missing or has related records.',
    );
  }
  if (!category || category.name !== `Temporary Razorpay Test Category ${marker}`) {
    throw new Error('Cleanup stopped without deleting anything: exact temporary category was not found.');
  }
  if (otherCategoryProducts > 0) {
    throw new Error('Cleanup stopped without deleting anything: test category contains other products.');
  }

  await prisma.$transaction(async (tx) => {
    await tx.user.delete({ where: { id: user.id } });
    await tx.product.delete({ where: { id: product.id } });
    await tx.productCategory.delete({ where: { id: category.id } });
    if (addressesUsingFixturePin === 0) {
      await tx.deliveryPincodeRate.deleteMany({
        where: { id: 'razorpay-test-pincode-600001' },
      });
    }
  });

  console.log(
    'Removed only the marked temporary customer and unused local product/category; retained PIN rate if an address uses it.',
  );
  console.log('No orders, payments, invoices, stock movements, or production records were deleted.');
} finally {
  await prisma.$disconnect();
}
