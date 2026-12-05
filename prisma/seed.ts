import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

const INITIAL_CATEGORIES = [
  {
    slug: 'cricket',
    name: 'Cricket',
    tagline: 'Hand-pressed English willow & match leather precision.',
    environmentLabel: 'FLOODLIT TEST ARENA',
    accentColor: '#C8FF00',
    coverImage: '/images/prod-cricket-bat.jpg',
    sortOrder: 1,
  },
  {
    slug: 'football',
    name: 'Football',
    tagline: 'Thermally bonded flight spheres & turf-locked traction.',
    environmentLabel: 'NIGHT PITCH STADIUM',
    accentColor: '#38BDF8',
    coverImage: '/images/prod-football.jpg',
    sortOrder: 2,
  },
  {
    slug: 'basketball',
    name: 'Basketball',
    tagline: 'Deep-channel composite grip built for indoor & street courts.',
    environmentLabel: 'HARDWOOD ARENA',
    accentColor: '#FF5A1F',
    coverImage: '/images/prod-basketball.jpg',
    sortOrder: 3,
  },
  {
    slug: 'badminton',
    name: 'Badminton',
    tagline: 'Ultra-high modulus carbon frames for explosive smash speed.',
    environmentLabel: 'PRO INDOOR COURT',
    accentColor: '#C8FF00',
    coverImage: '/images/prod-badminton.jpg',
    sortOrder: 4,
  },
  {
    slug: 'fitness-gym',
    name: 'Fitness & Gym',
    tagline: 'Precision-knurled steel & competition conditioning hardware.',
    environmentLabel: 'STRENGTH LAB',
    accentColor: '#F59E0B',
    coverImage: '/images/prod-gym.jpg',
    sortOrder: 5,
  },
  {
    slug: 'running',
    name: 'Running',
    tagline: 'Carbon-plated propulsion engineered for road & track PB chasing.',
    environmentLabel: 'NIGHT TRACK',
    accentColor: '#A3E635',
    coverImage: '/images/prod-running-shoe.jpg',
    sortOrder: 6,
  },
  {
    slug: 'sports-accessories',
    name: 'Sports Accessories',
    tagline: 'Thermal hydration, wraps, grips & tactical kit bags.',
    environmentLabel: 'LOCKER ROOM',
    accentColor: '#E4E4E7',
    coverImage: '/images/prod-accessories.jpg',
    sortOrder: 7,
  },
  {
    slug: 'other-sports',
    name: 'Other Sports Products',
    tagline: 'Tennis, table tennis, volleyball & court training essentials.',
    environmentLabel: 'MULTI-SPORT DOME',
    accentColor: '#22D3EE',
    coverImage: '/images/prod-badminton.jpg',
    sortOrder: 8,
  },
];

const INITIAL_TN_PINCODES = [
  { pincode: '600001', district: 'Chennai', area: 'Parrys / Central Chennai', deliveryCharge: 49, estimatedDaysMin: 1, estimatedDaysMax: 2, codAvailable: true, serviceable: true },
  { pincode: '600040', district: 'Chennai', area: 'Anna Nagar', deliveryCharge: 49, estimatedDaysMin: 1, estimatedDaysMax: 2, codAvailable: true, serviceable: true },
  { pincode: '641001', district: 'Coimbatore', area: 'Town Hall / RS Puram', deliveryCharge: 69, estimatedDaysMin: 2, estimatedDaysMax: 3, codAvailable: true, serviceable: true },
  { pincode: '625001', district: 'Madurai', area: 'Madurai Main', deliveryCharge: 79, estimatedDaysMin: 2, estimatedDaysMax: 3, codAvailable: true, serviceable: true },
  { pincode: '620001', district: 'Tiruchirappalli', area: 'Trichy Cantt', deliveryCharge: 79, estimatedDaysMin: 2, estimatedDaysMax: 4, codAvailable: true, serviceable: true },
  { pincode: '636001', district: 'Salem', area: 'Salem Junction', deliveryCharge: 79, estimatedDaysMin: 2, estimatedDaysMax: 4, codAvailable: true, serviceable: true },
  { pincode: '627001', district: 'Tirunelveli', area: 'Palayamkottai', deliveryCharge: 99, estimatedDaysMin: 3, estimatedDaysMax: 4, codAvailable: true, serviceable: true },
  { pincode: '632001', district: 'Vellore', area: 'Vellore Fort', deliveryCharge: 69, estimatedDaysMin: 2, estimatedDaysMax: 3, codAvailable: true, serviceable: true },
  { pincode: '638001', district: 'Erode', area: 'Erode Central', deliveryCharge: 79, estimatedDaysMin: 2, estimatedDaysMax: 4, codAvailable: true, serviceable: true },
  { pincode: '613001', district: 'Thanjavur', area: 'Thanjavur Palace Zone', deliveryCharge: 89, estimatedDaysMin: 3, estimatedDaysMax: 4, codAvailable: false, serviceable: true },
];

function inferRegionalDeliveryRate(district: string, pincode: string) {
  const d = district.toLowerCase();
  if (d === 'chennai' || pincode.startsWith('600')) {
    return { deliveryCharge: 49, estimatedDaysMin: 1, estimatedDaysMax: 2 };
  }
  if (['tiruvallur', 'kanchipuram', 'vellore', 'coimbatore'].includes(d)) {
    return { deliveryCharge: 69, estimatedDaysMin: 2, estimatedDaysMax: 3 };
  }
  if (
    [
      'madurai',
      'tiruchirappalli',
      'salem',
      'erode',
      'namakkal',
      'karur',
      'dindigul',
      'villupuram',
      'cuddalore',
      'krishnagiri',
      'dharmapuri',
      'tiruvannamalai',
    ].includes(d)
  ) {
    return { deliveryCharge: 79, estimatedDaysMin: 2, estimatedDaysMax: 4 };
  }
  return { deliveryCharge: 89, estimatedDaysMin: 3, estimatedDaysMax: 4 };
}

export async function seedBaseData() {
  for (const cat of INITIAL_CATEGORIES) {
    await prisma.productCategory.upsert({
      where: { slug: cat.slug },
      update: {
        name: cat.name,
        tagline: cat.tagline,
        environmentLabel: cat.environmentLabel,
        accentColor: cat.accentColor,
        coverImage: cat.coverImage,
        sortOrder: cat.sortOrder,
      },
      create: cat,
    });
  }

  const tnJsonPath = path.resolve(process.cwd(), 'prisma', 'data', 'tamil_nadu_pincodes.json');
  const existingCount = await prisma.deliveryPincodeRate.count();

  if (existingCount < 2000 && fs.existsSync(tnJsonPath)) {
    const allTn = JSON.parse(fs.readFileSync(tnJsonPath, 'utf8')) as Array<{
      pincode: string;
      district: string;
      area: string;
    }>;
    const existingRows = await prisma.deliveryPincodeRate.findMany({
      select: { pincode: true },
    });
    const existingSet = new Set(existingRows.map((r) => r.pincode));

    const toInsert = allTn
      .filter((entry) => !existingSet.has(entry.pincode))
      .map((entry) => {
        const tier = inferRegionalDeliveryRate(entry.district, entry.pincode);
        return {
          pincode: entry.pincode,
          district: entry.district,
          area: entry.area,
          state: 'Tamil Nadu',
          deliveryCharge: tier.deliveryCharge,
          estimatedDaysMin: tier.estimatedDaysMin,
          estimatedDaysMax: tier.estimatedDaysMax,
          codAvailable: true,
          serviceable: true,
        };
      });

    for (let i = 0; i < toInsert.length; i += 400) {
      await prisma.deliveryPincodeRate.createMany({
        data: toInsert.slice(i, i + 400),
      });
    }
  }

  for (const pin of INITIAL_TN_PINCODES) {
    await prisma.deliveryPincodeRate.upsert({
      where: { pincode: pin.pincode },
      update: {
        codAvailable: pin.codAvailable,
        serviceable: pin.serviceable,
      },
      create: { ...pin, state: 'Tamil Nadu' },
    });
  }
}

const isMain = process.argv[1] === fileURLToPath(import.meta.url);
if (isMain) {
  seedBaseData()
    .then(async () => {
      const count = await prisma.deliveryPincodeRate.count();
      console.log(`Seeded 8 sports categories and ${count} Tamil Nadu PIN code rates (0 test products).`);
      await prisma.$disconnect();
    })
    .catch(async (e) => {
      console.error(e);
      await prisma.$disconnect();
      process.exit(1);
    });
}
