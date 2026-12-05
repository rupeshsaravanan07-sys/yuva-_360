import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { prisma } from '../lib/prisma';

dotenv.config();

async function main() {
  const dbUrl = process.env.DATABASE_URL || 'file:./dev.db';
  const backupsDir = path.resolve(process.cwd(), 'storage', 'backups');
  fs.mkdirSync(backupsDir, { recursive: true });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

  if (dbUrl.startsWith('file:')) {
    const rawRel = dbUrl.slice('file:'.length);
    const sourceFile = path.isAbsolute(rawRel)
      ? rawRel
      : path.resolve(process.cwd(), 'prisma', rawRel);

    if (!fs.existsSync(sourceFile)) {
      throw new Error(`SQLite database file not found at ${sourceFile}`);
    }

    const destFile = path.join(backupsDir, `apex-arena-${stamp}.db`);
    // Flush WAL frames into main database file before copying
    await prisma.$queryRawUnsafe('PRAGMA wal_checkpoint(FULL);').catch(() => {});
    fs.copyFileSync(sourceFile, destFile);

    const sizeBytes = fs.statSync(destFile).size;
    console.log(`SQLite backup written: ${destFile} (${sizeBytes} bytes)`);

    // Retain most recent 14 backups
    const files = fs
      .readdirSync(backupsDir)
      .filter((f) => f.startsWith('apex-arena-') && f.endsWith('.db'))
      .sort()
      .reverse();
    for (const stale of files.slice(14)) {
      fs.unlinkSync(path.join(backupsDir, stale));
    }
    return;
  }

  // PostgreSQL backup helper guidance for production cutover
  const dumpFile = path.join(backupsDir, `apex-arena-pg-${stamp}.sql`);
  console.log('Non-SQLite DATABASE_URL detected. Run PostgreSQL backup via pg_dump:');
  console.log(`  pg_dump "${dbUrl}" --no-owner --format=plain > "${dumpFile}"`);
}

main()
  .catch((err) => {
    console.error('Database backup failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
