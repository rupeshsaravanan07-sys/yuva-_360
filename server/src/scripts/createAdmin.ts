import bcrypt from 'bcryptjs';
import dotenv from 'dotenv';
import { prisma } from '../lib/prisma';

dotenv.config();

async function main() {
  const email = (process.env.ADMIN_SEED_EMAIL || process.argv[2] || '').trim().toLowerCase();
  const password = process.env.ADMIN_SEED_PASSWORD || process.argv[3] || '';
  const fullName = process.env.ADMIN_SEED_NAME || process.argv[4] || 'Store Owner';

  if (!email || !password || password.length < 8) {
    console.error(
      'Usage: npx tsx server/src/scripts/createAdmin.ts <email> <password(8+ chars)> [fullName]',
    );
    console.error('Or set ADMIN_SEED_EMAIL and ADMIN_SEED_PASSWORD in your environment.');
    process.exit(1);
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const existing = await prisma.adminUser.findUnique({ where: { email } });

  if (existing) {
    await prisma.adminUser.update({
      where: { id: existing.id },
      data: { fullName, passwordHash, role: 'SUPER_ADMIN', isActive: true },
    });
    console.log(`Updated SUPER_ADMIN account: ${email}`);
  } else {
    await prisma.adminUser.create({
      data: {
        email,
        fullName,
        passwordHash,
        role: 'SUPER_ADMIN',
        isActive: true,
      },
    });
    console.log(`Created SUPER_ADMIN account: ${email}`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
