import { createApp } from './app';
import { env } from './config/env';
import { prisma } from './lib/prisma';
import { REMINDER_INTERVAL_MINUTES, runDeliveryReminders } from './services/reminderService';

const app = createApp();

const executeAutomaticReminders = () => {
  runDeliveryReminders().catch((err) => {
    console.error('Automatic delivery reminder job failed:', err);
  });
};

const server = app.listen(env.port, () => {
  console.log(`Yuva360 Sports Club API server listening on http://localhost:${env.port}`);
  // Run immediately on boot and then automatically every REMINDER_INTERVAL_MINUTES
  executeAutomaticReminders();
});

const reminderInterval = setInterval(
  executeAutomaticReminders,
  REMINDER_INTERVAL_MINUTES * 60 * 1000,
);

async function shutdown() {
  clearInterval(reminderInterval);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
