import { Router } from 'express';
import { prisma } from '../lib/prisma';

const router = Router();

function formatEstimateWindow(minDays: number, maxDays: number): string {
  const now = new Date();
  const minDate = new Date(now);
  minDate.setDate(now.getDate() + minDays);
  const maxDate = new Date(now);
  maxDate.setDate(now.getDate() + maxDays);
  const fmt = (d: Date) =>
    d.toLocaleDateString('en-IN', { weekday: 'short', month: 'short', day: 'numeric' });
  return `${fmt(minDate)} – ${fmt(maxDate)}`;
}

// GET /api/pincodes/:pin (Strict Tamil Nadu own-fleet validation)
router.get('/:pin', async (req, res) => {
  const pin = String(req.params.pin).trim();
  if (!/^\d{6}$/.test(pin)) {
    res.status(400).json({
      status: 'invalid',
      message: 'Enter a valid 6-digit PIN code.',
    });
    return;
  }

  const num = Number(pin);
  if (num < 600001 || num > 643253) {
    res.status(422).json({
      status: 'outside-tn',
      message: 'Currently we deliver exclusively within Tamil Nadu (PIN 600001–643253).',
    });
    return;
  }

  const rate = await prisma.deliveryPincodeRate.findUnique({ where: { pincode: pin } });
  if (!rate) {
    res.status(404).json({
      status: 'unserviceable',
      message: `PIN ${pin} is not yet configured in our Tamil Nadu own-fleet rate table.`,
    });
    return;
  }

  if (!rate.serviceable) {
    res.status(422).json({
      status: 'unserviceable',
      message: `Delivery to ${rate.district} (${pin}) is currently paused.`,
    });
    return;
  }

  res.json({
    status: 'serviceable',
    rate: {
      pincode: rate.pincode,
      district: rate.district,
      area: rate.area,
      state: rate.state,
      deliveryCharge: rate.deliveryCharge,
      estimatedDaysMin: rate.estimatedDaysMin,
      estimatedDaysMax: rate.estimatedDaysMax,
      codAvailable: rate.codAvailable,
      serviceable: rate.serviceable,
    },
    estimatedWindowLabel: formatEstimateWindow(rate.estimatedDaysMin, rate.estimatedDaysMax),
  });
});

export default router;
