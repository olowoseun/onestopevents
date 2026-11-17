/**
 * Idempotent seed: creates staff users, categories, items and bundles if they don't
 * already exist (matched by email / slug / sku). Existing records are left untouched,
 * so re-running is safe and never overwrites edits made in the admin panel.
 *
 * Usage: npm run seed
 * Passwords come from SEED_PASSWORD (required in production).
 */
import { getPayload, type Payload } from 'payload'

import config from '@payload-config'
import type { Category, Item } from '@/payload-types'
import type { Role } from '@/access/roles'
import { slugify } from '@/collections/Categories'

type SeedUser = { email: string; fullName: string; role: Role }
type SeedCategory = { name: string; description: string }
type SeedItem = {
  sku: string
  name: string
  category: string // category name
  description: string
  totalOwned: number
  dailyRate: number
  weekendRate: number
  replacementCost: number
  dimensions: string
}
type SeedBundle = {
  sku: string
  name: string
  description: string
  bundleDailyRate: number
  bundleItems: { sku: string; quantityPerBundle: number }[]
}

// super_admin first: on an empty DB the first user is auto-promoted to super_admin.
const users: SeedUser[] = [
  { email: 'admin@rental.test', fullName: 'Ada Admin', role: 'super_admin' },
  { email: 'warehouse@rental.test', fullName: 'Wale Warehouse', role: 'warehouse_manager' },
  { email: 'sales@rental.test', fullName: 'Sade Sales', role: 'sales_agent' },
]

const categories: SeedCategory[] = [
  {
    name: 'Canopies & Tents',
    description: 'Marquees, frame tents and pop-up canopies for outdoor events.',
  },
  { name: 'Chairs & Seating', description: 'Banquet, ceremony and lounge seating.' },
  { name: 'Tables', description: 'Banquet, round and cocktail tables.' },
  {
    name: 'Cutlery & Cooking Gear',
    description: 'Serving ware, silverware and catering equipment.',
  },
]

const items: SeedItem[] = [
  // Canopies & Tents
  {
    sku: 'CAN-MAR-2040',
    name: '20x40ft Marquee Canopy',
    category: 'Canopies & Tents',
    description:
      'White pole marquee seating up to 80 guests banquet-style. Includes stakes and sidewalls.',
    totalOwned: 6,
    dailyRate: 450,
    weekendRate: 800,
    replacementCost: 6500,
    dimensions: '20ft x 40ft, 10ft eave height',
  },
  {
    sku: 'CAN-FRM-2020',
    name: '20x20ft Frame Tent',
    category: 'Canopies & Tents',
    description: 'Pole-free aluminium frame tent, ideal for patios and garden parties.',
    totalOwned: 10,
    dailyRate: 220,
    weekendRate: 400,
    replacementCost: 3200,
    dimensions: '20ft x 20ft, 8ft eave height',
  },
  {
    sku: 'CAN-POP-1010',
    name: '10x10ft Pop-Up Canopy',
    category: 'Canopies & Tents',
    description:
      'Quick-setup instant canopy for vendor stalls, registration desks and food stations.',
    totalOwned: 25,
    dailyRate: 45,
    weekendRate: 80,
    replacementCost: 350,
    dimensions: '10ft x 10ft',
  },
  // Chairs & Seating
  {
    sku: 'CHR-CHV-GLD',
    name: 'Chiavari Gold Chair',
    category: 'Chairs & Seating',
    description: 'Classic gold resin Chiavari chair with ivory seat cushion.',
    totalOwned: 400,
    dailyRate: 6,
    weekendRate: 10,
    replacementCost: 85,
    dimensions: '16"W x 16"D x 36"H',
  },
  {
    sku: 'CHR-FLD-WHT',
    name: 'White Folding Chair',
    category: 'Chairs & Seating',
    description: 'Padded white folding chair for ceremonies and general seating.',
    totalOwned: 600,
    dailyRate: 2.5,
    weekendRate: 4,
    replacementCost: 25,
    dimensions: '18"W x 18"D x 31"H',
  },
  {
    sku: 'CHR-XBK-WD',
    name: 'Crossback Wooden Chair',
    category: 'Chairs & Seating',
    description: 'Rustic fruitwood crossback chair for garden and barn-style events.',
    totalOwned: 150,
    dailyRate: 7,
    weekendRate: 12,
    replacementCost: 120,
    dimensions: '18"W x 20"D x 35"H',
  },
  // Tables
  {
    sku: 'TBL-BNQ-6FT',
    name: '6ft Banquet Table',
    category: 'Tables',
    description: 'Rectangular folding banquet table, seats 6–8.',
    totalOwned: 80,
    dailyRate: 12,
    weekendRate: 20,
    replacementCost: 140,
    dimensions: '72"L x 30"W x 30"H',
  },
  {
    sku: 'TBL-RND-5FT',
    name: '5ft Round Table',
    category: 'Tables',
    description: 'Round banquet table, seats 8–10.',
    totalOwned: 60,
    dailyRate: 14,
    weekendRate: 24,
    replacementCost: 180,
    dimensions: '60" diameter x 30"H',
  },
  {
    sku: 'TBL-CKT-30',
    name: 'Cocktail High-Top Table',
    category: 'Tables',
    description: 'Standing-height cocktail table for receptions and mingling areas.',
    totalOwned: 40,
    dailyRate: 15,
    weekendRate: 25,
    replacementCost: 160,
    dimensions: '30" diameter x 42"H',
  },
  // Cutlery & Cooking Gear
  {
    sku: 'CUT-CHF-8QT',
    name: 'Stainless Chafing Dish',
    category: 'Cutlery & Cooking Gear',
    description:
      '8-quart full-size stainless chafing dish with water pan, food pan and fuel holders.',
    totalOwned: 50,
    dailyRate: 15,
    weekendRate: 25,
    replacementCost: 120,
    dimensions: '24"L x 14"W x 12"H, 8qt',
  },
  {
    sku: 'CUT-SLV-50',
    name: '50-Piece Silverware Set',
    category: 'Cutlery & Cooking Gear',
    description:
      'Stainless flatware for 10 place settings (dinner fork, salad fork, knife, spoon, teaspoon).',
    totalOwned: 30,
    dailyRate: 20,
    weekendRate: 35,
    replacementCost: 180,
    dimensions: 'Serves 10 guests',
  },
  {
    sku: 'CUT-BRN-GAS2',
    name: 'Commercial Gas Burner',
    category: 'Cutlery & Cooking Gear',
    description:
      'Double-ring high-pressure propane burner for outdoor catering. Regulator and hose included.',
    totalOwned: 15,
    dailyRate: 35,
    weekendRate: 60,
    replacementCost: 450,
    dimensions: '32"L x 16"W x 28"H',
  },
]

const bundles: SeedBundle[] = [
  {
    sku: 'BND-BANQ-50',
    name: '50-Guest Banquet Package',
    description:
      'Seated dinner for 50: gold Chiavari chairs, round tables, silverware and chafing dishes for buffet service.',
    bundleDailyRate: 495,
    bundleItems: [
      { sku: 'CHR-CHV-GLD', quantityPerBundle: 50 },
      { sku: 'TBL-RND-5FT', quantityPerBundle: 7 },
      { sku: 'CUT-SLV-50', quantityPerBundle: 5 },
      { sku: 'CUT-CHF-8QT', quantityPerBundle: 4 },
    ],
  },
  {
    sku: 'BND-GRDN-TENT',
    name: 'Outdoor Garden Party Tent Kit',
    description:
      'Covered garden party for 40: frame tent, crossback chairs, round tables, cocktail tables and a pop-up for the bar.',
    bundleDailyRate: 575,
    bundleItems: [
      { sku: 'CAN-FRM-2020', quantityPerBundle: 1 },
      { sku: 'CAN-POP-1010', quantityPerBundle: 1 },
      { sku: 'CHR-XBK-WD', quantityPerBundle: 40 },
      { sku: 'TBL-RND-5FT', quantityPerBundle: 5 },
      { sku: 'TBL-CKT-30', quantityPerBundle: 2 },
    ],
  },
]

type Counts = { created: number; skipped: number }
const tally = (): Counts => ({ created: 0, skipped: 0 })

async function seedUsers(payload: Payload, password: string): Promise<Counts> {
  const counts = tally()
  for (const user of users) {
    const { totalDocs } = await payload.count({
      collection: 'users',
      where: { email: { equals: user.email } },
    })
    if (totalDocs > 0) {
      counts.skipped++
      continue
    }
    await payload.create({ collection: 'users', data: { ...user, password } })
    counts.created++
  }
  return counts
}

async function seedCategories(
  payload: Payload,
): Promise<{ counts: Counts; byName: Map<string, Category['id']> }> {
  const counts = tally()
  const byName = new Map<string, Category['id']>()
  for (const category of categories) {
    const slug = slugify(category.name)
    const existing = await payload.find({
      collection: 'categories',
      where: { slug: { equals: slug } },
      limit: 1,
      depth: 0,
    })
    const found = existing.docs[0]
    if (found) {
      byName.set(category.name, found.id)
      counts.skipped++
      continue
    }
    const doc = await payload.create({ collection: 'categories', data: { ...category, slug } })
    byName.set(category.name, doc.id)
    counts.created++
  }
  return { counts, byName }
}

async function seedItems(
  payload: Payload,
  categoryIds: Map<string, Category['id']>,
): Promise<{ counts: Counts; bySku: Map<string, Item['id']> }> {
  const counts = tally()
  const bySku = new Map<string, Item['id']>()
  for (const { category, ...item } of items) {
    const categoryId = categoryIds.get(category)
    if (categoryId === undefined) throw new Error(`Unknown category "${category}" for ${item.sku}`)

    const existing = await payload.find({
      collection: 'items',
      where: { sku: { equals: item.sku } },
      limit: 1,
      depth: 0,
    })
    const found = existing.docs[0]
    if (found) {
      bySku.set(item.sku, found.id)
      counts.skipped++
      continue
    }
    const doc = await payload.create({
      collection: 'items',
      data: { ...item, category: categoryId },
    })
    bySku.set(item.sku, doc.id)
    counts.created++
  }
  return { counts, bySku }
}

async function seedBundles(payload: Payload, itemIds: Map<string, Item['id']>): Promise<Counts> {
  const counts = tally()
  for (const { bundleItems, ...bundle } of bundles) {
    const { totalDocs } = await payload.count({
      collection: 'bundles',
      where: { sku: { equals: bundle.sku } },
    })
    if (totalDocs > 0) {
      counts.skipped++
      continue
    }
    await payload.create({
      collection: 'bundles',
      data: {
        ...bundle,
        bundleItems: bundleItems.map(({ sku, quantityPerBundle }) => {
          const item = itemIds.get(sku)
          if (item === undefined)
            throw new Error(`Unknown item SKU "${sku}" in bundle ${bundle.sku}`)
          return { item, quantityPerBundle }
        }),
      },
    })
    counts.created++
  }
  return counts
}

async function seed(): Promise<void> {
  const password = process.env.SEED_PASSWORD
  if (!password && process.env.NODE_ENV === 'production') {
    throw new Error('SEED_PASSWORD must be set when seeding in production.')
  }

  // Local API with default overrideAccess: true — trusted server-side seeding.
  const payload = await getPayload({ config })

  const userCounts = await seedUsers(payload, password ?? 'password123')
  const { counts: categoryCounts, byName } = await seedCategories(payload)
  const { counts: itemCounts, bySku } = await seedItems(payload, byName)
  const bundleCounts = await seedBundles(payload, bySku)

  const line = (label: string, c: Counts) =>
    `  ${label.padEnd(11)} ${c.created} created, ${c.skipped} already existed`
  payload.logger.info(
    [
      'Seed complete:',
      line('Users', userCounts),
      line('Categories', categoryCounts),
      line('Items', itemCounts),
      line('Bundles', bundleCounts),
      password
        ? ''
        : '  (users created with default password "password123"; set SEED_PASSWORD to override)',
    ]
      .filter(Boolean)
      .join('\n'),
  )
}

try {
  await seed()
  process.exit(0)
} catch (error) {
  console.error(error)
  process.exit(1)
}
