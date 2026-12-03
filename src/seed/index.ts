/**
 * Idempotent seed: creates system roles, staff users, categories, items, bundles, maintenance,
 * customers and bookings if they don't already exist (matched by email / slug / sku / seedKey). Existing
 * records are left untouched, so re-running is safe and never overwrites admin edits.
 *
 * After seeding it verifies the availability engine end to end. Verification creates temporary
 * probe bookings and briefly edits a bundle and an item (all restored), so it only runs
 * outside production, or when `verify` is passed explicitly (`payload run` drops `--flags`).
 *
 * Usage: npm run seed [-- verify]
 * Passwords come from SEED_PASSWORD (required in production).
 */
import { APIError, getPayload, type Payload } from 'payload'

import config from '@payload-config'
import type {
  Booking,
  Bundle,
  Category,
  Customer,
  Item,
  ItemMaintenance,
  Role,
} from '@/payload-types'
import { SYSTEM_ROLES, type SystemRoleSlug } from '@/access/permissions'
import { slugify } from '@/collections/categories'
import { addDays, daysInRange, toDay, toDayNoonISO } from '@/lib/dates'
import { relationId } from '@/lib/relations'
import { getAvailableBundles, getAvailableInventory } from '@/services/availability'
import { computeBlockedDates, confirmBookingWithLock } from '@/services/bookings'
import { rentalDays, roundMoney } from '@/services/pricing'
import { ensureSystemRoles } from '@/services/roles'

/** Returns `value`, or throws if a record the seed depends on is missing. */
const must = <T>(value: T | null | undefined, what: string): T => {
  if (value == null) throw new Error(`Seed: ${what} not found.`)
  return value
}

type SeedUser = { email: string; fullName: string; role: SystemRoleSlug }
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
  { email: 'admin@rental.test', fullName: 'Demo Admin', role: 'super_admin' },
  { email: 'warehouse@rental.test', fullName: 'Demo Warehouse Manager', role: 'warehouse_manager' },
  { email: 'sales@rental.test', fullName: 'Demo Sales Agent', role: 'sales_agent' },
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

/**
 * Built-in roles with their default permission matrices (`isSystemRole: true`). Existing roles
 * are left as admins configured them.
 */
async function seedRoles(
  payload: Payload,
): Promise<{ counts: Counts; bySlug: Map<string, Role['id']> }> {
  const counts = tally()
  const { totalDocs: existing } = await payload.count({
    collection: 'roles',
    where: { slug: { in: SYSTEM_ROLES.map((r) => r.slug) } },
  })
  const bySlug = await ensureSystemRoles(payload)
  counts.skipped = existing
  counts.created = SYSTEM_ROLES.length - existing
  return { counts, bySlug }
}

async function seedUsers(
  payload: Payload,
  password: string,
  roles: Map<string, Role['id']>,
): Promise<Counts> {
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
    await payload.create({
      collection: 'users',
      data: { ...user, role: must(roles.get(user.role), `role "${user.role}"`), password },
    })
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

/** Monday–Sunday of next week (UTC calendar days). */
const nextWeek = (): { start: string; end: string } => {
  const today = toDay(new Date())
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay() // 0 = Sun
  const start = addDays(today, (8 - dow) % 7 || 7)
  return { start, end: addDays(start, 6) }
}

type SeedMaintenance = {
  sku: string
  quantity: number
  reason: ItemMaintenance['reason']
  notes: string
  /** Offset in days from next Monday, inclusive. */
  fromDay: number
  toDay: number
}

const maintenance: SeedMaintenance[] = [
  {
    sku: 'CHR-CHV-GLD',
    quantity: 5,
    reason: 'repair',
    notes: 'Seed: 5 chairs with cracked legs out at the repair shop for the week.',
    fromDay: 0,
    toDay: 6,
  },
  {
    sku: 'CAN-MAR-2040',
    quantity: 1,
    reason: 'cleaning',
    notes: 'Seed: deep clean and dry-out after a muddy outdoor wedding.',
    fromDay: 0,
    toDay: 2,
  },
]

async function seedMaintenance(
  payload: Payload,
  itemIds: Map<string, Item['id']>,
): Promise<Counts> {
  const counts = tally()
  const { start } = nextWeek()
  const reporter = (
    await payload.find({
      collection: 'users',
      where: { email: { equals: 'warehouse@rental.test' } },
      limit: 1,
      depth: 0,
    })
  ).docs[0]

  for (const record of maintenance) {
    const item = itemIds.get(record.sku)
    if (item === undefined) throw new Error(`Unknown item SKU "${record.sku}" in maintenance seed`)

    // Idempotency key: item + reason + notes (dates are relative, so they can't be the key).
    const { totalDocs } = await payload.count({
      collection: 'item-maintenance',
      where: {
        and: [
          { item: { equals: item } },
          { reason: { equals: record.reason } },
          { notes: { equals: record.notes } },
        ],
      },
    })
    if (totalDocs > 0) {
      counts.skipped++
      continue
    }
    await payload.create({
      collection: 'item-maintenance',
      data: {
        item,
        quantity: record.quantity,
        reason: record.reason,
        notes: record.notes,
        startDate: toDayNoonISO(addDays(start, record.fromDay)),
        endDate: toDayNoonISO(addDays(start, record.toDay)),
        reportedBy: reporter?.id,
      },
    })
    counts.created++
  }
  return counts
}

/**
 * Prints next week's availability and cross-checks the SQL engine (per-day peak of
 * reservations + maintenance) against an independent calculation via the Local API.
 */
async function verifyAvailability(payload: Payload): Promise<void> {
  const { start, end } = nextWeek()
  const inventory = await getAvailableInventory(start, end, { payload })
  const bundleStock = await getAvailableBundles(start, end, { payload }, inventory)
  const expected = await independentAvailability(payload, start, end)
  const mismatches = inventory.filter((i) => i.availableQty !== expected.get(i.itemId)?.available)

  const pad = (v: string | number, n: number) => String(v).padStart(n)
  const lines = [
    `Availability for next week (${start} → ${end}), usage on each item's busiest day:`,
    `  ${'SKU'.padEnd(14)}${'Item'.padEnd(26)}${pad('Owned', 6)}${pad('Rsvd', 6)}${pad('Maint', 6)}${pad('Avail', 6)}  Peak day`,
    ...inventory.map(
      (i) =>
        `  ${i.sku.padEnd(14)}${i.name.slice(0, 25).padEnd(26)}${pad(i.totalOwned, 6)}${pad(i.reservedQty, 6)}${pad(i.maintenanceQty, 6)}${pad(i.availableQty, 6)}  ${i.peakDate ?? '-'}${i.isOverAllocated ? '  ⚠ over-allocated' : ''}`,
    ),
    '',
    '  Bundles:',
    ...bundleStock.map(
      (b) =>
        `  ${b.sku.padEnd(14)}${b.name.slice(0, 32).padEnd(33)}${pad(b.availableBundles, 4)} sets  (bottleneck: ${b.bottleneck ? `${b.bottleneck.name} ${b.bottleneck.availableQty}/${b.bottleneck.quantityPerBundle}` : 'n/a'})`,
    ),
    '',
    mismatches.length === 0
      ? `  ✓ Engine availability matches the independent per-day calculation for ${inventory.length} items.`
      : `  ✗ Availability mismatch for: ${mismatches.map((m) => `${m.sku} (engine ${m.availableQty}, expected ${expected.get(m.itemId)?.available})`).join(', ')}`,
  ]
  payload.logger.info(lines.join('\n'))
  if (mismatches.length > 0) throw new Error('Availability verification failed.')
}

/* ───────────────────────────── customers & bookings ───────────────────────────── */

const customers: Omit<Customer, 'id' | 'createdAt' | 'updatedAt' | 'bookings'>[] = [
  {
    fullName: 'Demo Customer A',
    companyName: 'Sample Weddings & Events',
    email: 'customer-a@sample-weddings.test',
    phone: '+000 000 000 0001',
    billingAddress: '1 Example Avenue, Demo District, Lagos',
  },
  {
    fullName: 'Demo Customer B',
    companyName: 'Demo Consulting Ltd',
    email: 'customer-b@demo-consulting.test',
    phone: '+000 000 000 0002',
    billingAddress: 'Unit 2, 10 Placeholder Road, Demo District, Lagos',
  },
  {
    fullName: 'Demo Customer C',
    email: 'customer-c@example.test',
    phone: '+000 000 000 0003',
    billingAddress: '3 Fixture Close, Demo District, Lagos',
  },
]

type SeedLine = { sku: string; quantity: number }
type SeedBooking = {
  /** Idempotency key, stored in the hidden `seedKey` field. */
  seedKey: string
  notes: string
  customerEmail: string
  status: Booking['status']
  /** Day offsets from next Monday (inclusive). */
  eventFrom: number
  eventTo: number
  deliveryAddress: string
  securityDeposit: number
  lines: SeedLine[]
}

// Event days relative to next Monday (0). All overlap Fri–Sat to exercise stock contention.
const seedBookings: SeedBooking[] = [
  {
    seedKey: 'booking:wedding-sample',
    notes: 'Seed booking: Sample wedding reception.',
    customerEmail: 'customer-a@sample-weddings.test',
    status: 'confirmed',
    eventFrom: 4, // Fri
    eventTo: 5, // Sat
    deliveryAddress: 'Example Gardens, Demo District, Lagos',
    securityDeposit: 500,
    lines: [
      { sku: 'CHR-CHV-GLD', quantity: 150 },
      { sku: 'TBL-RND-5FT', quantity: 18 },
      { sku: 'CAN-MAR-2040', quantity: 1 },
      { sku: 'CUT-CHF-8QT', quantity: 4 },
    ],
  },
  {
    seedKey: 'booking:dinner-demo-consulting',
    notes: 'Seed booking: Demo Consulting year-end client dinner.',
    customerEmail: 'customer-b@demo-consulting.test',
    status: 'confirmed',
    eventFrom: 5, // Sat
    eventTo: 5,
    deliveryAddress: 'Demo Consulting rooftop, Demo District, Lagos',
    securityDeposit: 300,
    lines: [
      { sku: 'BND-BANQ-50', quantity: 2 },
      { sku: 'TBL-CKT-30', quantity: 10 },
    ],
  },
  {
    seedKey: 'booking:party-customer-c-40th',
    notes: 'Seed booking: Demo Customer C 40th birthday garden party.',
    customerEmail: 'customer-c@example.test',
    status: 'dispatched',
    eventFrom: 3, // Thu
    eventTo: 4, // Fri
    deliveryAddress: '3 Fixture Close, Demo District, Lagos',
    securityDeposit: 400,
    lines: [
      { sku: 'BND-GRDN-TENT', quantity: 1 },
      { sku: 'CUT-BRN-GAS2', quantity: 2 },
    ],
  },
  {
    seedKey: 'booking:quote-sample-over-capacity',
    notes: 'Seed booking: Sample engagement party (quote, intentionally over capacity).',
    customerEmail: 'customer-a@sample-weddings.test',
    status: 'quote',
    eventFrom: 5, // Sat
    eventTo: 5,
    deliveryAddress: 'Demo Lakeside Park, Demo District, Lagos',
    securityDeposit: 0,
    lines: [
      { sku: 'CHR-CHV-GLD', quantity: 200 },
      { sku: 'TBL-RND-5FT', quantity: 25 },
    ],
  },
]

async function seedCustomers(
  payload: Payload,
): Promise<{ counts: Counts; byEmail: Map<string, Customer['id']> }> {
  const counts = tally()
  const byEmail = new Map<string, Customer['id']>()
  for (const customer of customers) {
    const existing = (
      await payload.find({
        collection: 'customers',
        where: { email: { equals: customer.email } },
        limit: 1,
        depth: 0,
      })
    ).docs[0]
    if (existing) {
      byEmail.set(customer.email, existing.id)
      counts.skipped++
      continue
    }
    const doc = await payload.create({ collection: 'customers', data: customer })
    byEmail.set(customer.email, doc.id)
    counts.created++
  }
  return { counts, byEmail }
}

/** Event dates plus the default blocked window (exactly what the Bookings hooks compute). */
const bookingDates = (eventFrom: string, eventTo: string) => {
  const eventStartDate = toDayNoonISO(eventFrom)
  const eventEndDate = toDayNoonISO(eventTo)
  const blocked = must(computeBlockedDates({ eventStartDate, eventEndDate }), 'blocked dates')
  return { eventStartDate, eventEndDate, ...blocked }
}

/**
 * Finds a seeded booking by `seedKey`. Bookings seeded before `seedKey` existed are matched
 * once by their original notes and adopted (given their key).
 */
async function findSeedBooking(
  payload: Payload,
  booking: SeedBooking,
): Promise<Booking | undefined> {
  const bySeedKey = (
    await payload.find({
      collection: 'bookings',
      where: { seedKey: { equals: booking.seedKey } },
      limit: 1,
      depth: 0,
    })
  ).docs[0]
  if (bySeedKey) return bySeedKey
  const legacy = (
    await payload.find({
      collection: 'bookings',
      where: { and: [{ notes: { equals: booking.notes } }, { seedKey: { exists: false } }] },
      limit: 1,
      depth: 0,
    })
  ).docs[0]
  if (!legacy) return undefined
  return payload.update({
    collection: 'bookings',
    id: legacy.id,
    data: { seedKey: booking.seedKey },
    depth: 0,
  })
}

async function seedBookingsData(
  payload: Payload,
  customerIds: Map<string, Customer['id']>,
  itemIds: Map<string, Item['id']>,
): Promise<{ counts: Counts; ids: Booking['id'][]; createdIds: Set<Booking['id']> }> {
  const counts = tally()
  const ids: Booking['id'][] = []
  const createdIds = new Set<Booking['id']>()
  const { start } = nextWeek()
  const salesAgent = (
    await payload.find({
      collection: 'users',
      where: { email: { equals: 'sales@rental.test' } },
      limit: 1,
      depth: 0,
    })
  ).docs[0]
  const bundleIds = new Map(
    (
      await payload.find({
        collection: 'bundles',
        depth: 0,
        pagination: false,
        select: { sku: true },
      })
    ).docs.map((b) => [b.sku, b.id] as const),
  )

  for (const booking of seedBookings) {
    const existing = await findSeedBooking(payload, booking)
    if (existing) {
      ids.push(existing.id)
      counts.skipped++
      continue
    }

    const customer = must(
      customerIds.get(booking.customerEmail),
      `customer ${booking.customerEmail}`,
    )
    const lineItems: Booking['lineItems'] = booking.lines.map(({ sku, quantity }) => {
      const bundle = bundleIds.get(sku)
      if (bundle !== undefined) return { lineType: 'bundle', bundle, quantity }
      return { lineType: 'item', item: must(itemIds.get(sku), `item SKU "${sku}"`), quantity }
    })

    // Booking number, price/bundle snapshots and totals are computed by the Bookings hooks.
    const doc = await payload.create({
      collection: 'bookings',
      data: {
        seedKey: booking.seedKey,
        customer,
        status: booking.status,
        assignedAgent: salesAgent?.id,
        ...bookingDates(addDays(start, booking.eventFrom), addDays(start, booking.eventTo)),
        deliveryAddress: booking.deliveryAddress,
        securityDeposit: booking.securityDeposit,
        notes: booking.notes,
        lineItems,
      },
    })
    ids.push(doc.id)
    createdIds.add(doc.id)
    counts.created++
  }
  return { counts, ids, createdIds }
}

/* ───────────────────────────── booking verification ───────────────────────────── */

type Check = { name: string; ok: boolean; detail?: string }
type CheckFn = (name: string, ok: boolean, detail?: string) => void

/**
 * Independent (Local API + JS) availability for a range, to cross-check the SQL engine:
 * usage per day = reservations + maintenance covering that day; availability is limited by
 * each item's busiest day.
 */
async function independentAvailability(payload: Payload, start: string, end: string) {
  const [items, bundles, bookings, holdbacks] = await Promise.all([
    payload.find({ collection: 'items', depth: 0, pagination: false }),
    payload.find({ collection: 'bundles', depth: 0, pagination: false }),
    payload.find({
      collection: 'bookings',
      depth: 0,
      pagination: false,
      where: { status: { in: ['confirmed', 'dispatched'] } },
    }),
    payload.find({
      collection: 'item-maintenance',
      depth: 0,
      pagination: false,
      where: { isResolved: { not_equals: true } },
    }),
  ])
  const days = Array.from({ length: daysInRange(start, end) }, (_, i) => addDays(start, i))
  const usage = new Map<Item['id'], Map<string, number>>()
  const add = (item: unknown, from: string, to: string, qty: number) => {
    const id = relationId(item)
    if (id === undefined) return
    const byDay = usage.get(id) ?? new Map<string, number>()
    for (const day of days) {
      if (toDay(from) <= day && toDay(to) >= day) byDay.set(day, (byDay.get(day) ?? 0) + qty)
    }
    usage.set(id, byDay)
  }

  for (const b of bookings.docs) {
    for (const line of b.lineItems) {
      if (line.lineType === 'item')
        add(line.item, b.blockedStartDate, b.blockedEndDate, line.quantity)
      if (line.lineType === 'bundle') {
        const snapshot = line.bundleComponentsSnapshot ?? []
        const components =
          snapshot.length > 0
            ? snapshot
            : (bundles.docs.find((x) => x.id === relationId(line.bundle))?.bundleItems ?? [])
        for (const c of components) {
          add(c.item, b.blockedStartDate, b.blockedEndDate, line.quantity * c.quantityPerBundle)
        }
      }
    }
  }
  for (const m of holdbacks.docs) add(m.item, m.startDate, m.endDate, m.quantity)

  return new Map(
    items.docs.map((i) => {
      const peak = Math.max(0, ...(usage.get(i.id)?.values() ?? []))
      return [i.id, { name: i.name, peak, available: Math.max(0, i.totalOwned - peak) }] as const
    }),
  )
}

/** Runs `fn`, returning the HTTP status / message it failed with (status 0 = it succeeded). */
const captureError = async (fn: () => Promise<unknown>) => {
  try {
    await fn()
    return { status: 0, message: 'succeeded' }
  } catch (error) {
    return {
      status: error instanceof APIError ? error.status : -1,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

/** Temporary verification bookings are tagged with this seedKey prefix and always removed. */
const PROBE_PREFIX = 'probe:'
const PROBE_MAINTENANCE_NOTE = 'Seed verification probe (temporary)'

async function deleteProbes(payload: Payload): Promise<void> {
  await payload.delete({ collection: 'bookings', where: { seedKey: { like: PROBE_PREFIX } } })
  await payload.delete({
    collection: 'item-maintenance',
    where: { notes: { equals: PROBE_MAINTENANCE_NOTE } },
  })
}

type ProbeLine =
  | { lineType: 'item'; item: Item['id']; quantity: number }
  | { lineType: 'bundle'; bundle: Bundle['id']; quantity: number }

const createProbe = (
  payload: Payload,
  key: string,
  probe: {
    customer: Customer['id']
    status: Booking['status']
    from: string
    to: string
    lines: ProbeLine[]
  },
) =>
  payload.create({
    collection: 'bookings',
    data: {
      seedKey: `${PROBE_PREFIX}${key}`,
      customer: probe.customer,
      status: probe.status,
      notes: PROBE_MAINTENANCE_NOTE,
      ...bookingDates(probe.from, probe.to),
      lineItems: probe.lines,
    },
    depth: 0,
  })

/**
 * Exercises the engine rules end to end on dates three weeks out, using probe bookings that are
 * removed afterwards (catalog edits are restored).
 */
async function verifyEngineRules(
  payload: Payload,
  check: CheckFn,
  customer: Customer['id'],
  itemIds: Map<string, Item['id']>,
): Promise<void> {
  const chairs = await payload.findByID({
    collection: 'items',
    id: must(itemIds.get('CHR-FLD-WHT'), 'item CHR-FLD-WHT'),
    depth: 0,
  })
  const banquet = must(
    (
      await payload.find({
        collection: 'bundles',
        where: { sku: { equals: 'BND-BANQ-50' } },
        limit: 1,
        depth: 0,
      })
    ).docs[0],
    'bundle BND-BANQ-50',
  )
  const gold = must(itemIds.get('CHR-CHV-GLD'), 'item CHR-CHV-GLD')
  const base = addDays(nextWeek().start, 14)
  const owned = chairs.totalOwned // 600 white folding chairs, not used by other seed data
  const big = Math.floor(owned * (2 / 3)) // two of these can't share a day
  const span = Math.floor(owned / 4) // fits beside one `big` booking, not beside two
  let duplicateId: Booking['id'] | undefined

  try {
    // (a) Per-day peak: two non-overlapping bookings don't add up for a spanning booking.
    const p1 = await createProbe(payload, 'peak-1', {
      customer,
      status: 'confirmed',
      from: base,
      to: base,
      lines: [{ lineType: 'item', item: chairs.id, quantity: big }],
    })
    const p2 = await createProbe(payload, 'peak-2', {
      customer,
      status: 'confirmed',
      from: addDays(base, 6),
      to: addDays(base, 6),
      lines: [{ lineType: 'item', item: chairs.id, quantity: big }],
    })
    const spanning = await createProbe(payload, 'peak-span', {
      customer,
      status: 'quote',
      from: base,
      to: addDays(base, 6),
      lines: [{ lineType: 'item', item: chairs.id, quantity: span }],
    })
    const confirmSpan = await captureError(() => confirmBookingWithLock(payload, spanning.id))
    check(
      `Per-day peak: ${span} chairs across two separate ${big}-chair bookings (${owned} owned) confirms`,
      confirmSpan.status === 0,
      confirmSpan.message,
    )

    // (b) Stock reductions that would over-allocate confirmed bookings are rejected (409).
    const holdback = await captureError(() =>
      payload.create({
        collection: 'item-maintenance',
        data: {
          item: chairs.id,
          quantity: owned - big,
          reason: 'damaged',
          notes: PROBE_MAINTENANCE_NOTE,
          startDate: toDayNoonISO(base),
          endDate: toDayNoonISO(base),
        },
      }),
    )
    const { totalDocs: probeHoldbacks } = await payload.count({
      collection: 'item-maintenance',
      where: { notes: { equals: PROBE_MAINTENANCE_NOTE } },
    })
    check(
      'Over-allocating maintenance holdback is rejected with 409 and rolled back',
      holdback.status === 409 && probeHoldbacks === 0,
      holdback.message,
    )
    const reduce = await captureError(() =>
      payload.update({
        collection: 'items',
        id: chairs.id,
        data: { totalOwned: big + span - 1 },
      }),
    )
    const after = await payload.findByID({ collection: 'items', id: chairs.id, depth: 0 })
    check(
      'Lowering totalOwned below confirmed demand is rejected with 409 and rolled back',
      reduce.status === 409 && after.totalOwned === owned,
      reduce.message,
    )

    const archive = await captureError(() =>
      payload.update({ collection: 'items', id: chairs.id, data: { isArchived: true } }),
    )
    const stillActive = await payload.findByID({ collection: 'items', id: chairs.id, depth: 0 })
    check(
      'Archiving an item that confirmed bookings still need is rejected with 409',
      archive.status === 409 && stillActive.isArchived !== true,
      archive.message,
    )

    const deleteItem = await captureError(() =>
      payload.delete({ collection: 'items', id: chairs.id }),
    )
    const itemKept = await payload.count({
      collection: 'items',
      where: { id: { equals: chairs.id } },
    })
    check(
      'Deleting an item that bookings use is rejected with 409',
      deleteItem.status === 409 && itemKept.totalDocs === 1,
      deleteItem.message,
    )
    const deleteBundle = await captureError(() =>
      payload.delete({ collection: 'bundles', id: banquet.id }),
    )
    const bundleKept = await payload.count({
      collection: 'bundles',
      where: { id: { equals: banquet.id } },
    })
    check(
      'Deleting a bundle that bookings use is rejected with 409',
      deleteBundle.status === 409 && bundleKept.totalDocs === 1,
      deleteBundle.message,
    )

    // Duplicates (even via the Local API, bypassing field access) get a fresh number and no
    // seedKey, so the unique constraints can't be violated.
    const duplicate = await payload.duplicate({ collection: 'bookings', id: p1.id, depth: 0 })
    duplicateId = duplicate.id
    check(
      'Local API duplicate clears seedKey, gets a new number and starts as a quote',
      duplicate.seedKey == null &&
        duplicate.bookingNumber !== p1.bookingNumber &&
        duplicate.status === 'quote',
      `${duplicate.bookingNumber} ${duplicate.status} seedKey=${String(duplicate.seedKey)}`,
    )

    // (c) A widened buffer survives unrelated saves; moving the event shifts it.
    await payload.update({
      collection: 'bookings',
      id: p1.id,
      data: { blockedStartDate: toDayNoonISO(addDays(base, -3)) },
    })
    const dispatched = await payload.update({
      collection: 'bookings',
      id: p1.id,
      data: { status: 'dispatched' },
      depth: 0,
    })
    check(
      'Widened buffer (event −3) survives a status change to dispatched',
      toDay(dispatched.blockedStartDate) === addDays(base, -3) &&
        toDay(dispatched.blockedEndDate) === addDays(base, 1),
      `${toDay(dispatched.blockedStartDate)} → ${toDay(dispatched.blockedEndDate)}`,
    )
    const moved = await payload.update({
      collection: 'bookings',
      id: p2.id,
      data: {
        eventStartDate: toDayNoonISO(addDays(base, 8)),
        eventEndDate: toDayNoonISO(addDays(base, 8)),
      },
      depth: 0,
    })
    check(
      'Moving an event shifts its blocked window by the same number of days',
      toDay(moved.blockedStartDate) === addDays(base, 7) &&
        toDay(moved.blockedEndDate) === addDays(base, 9),
      `${toDay(moved.blockedStartDate)} → ${toDay(moved.blockedEndDate)}`,
    )

    // (d) Bundle contents and prices are snapshotted, even when lines are rewritten without ids.
    const day = addDays(base, 20)
    const goldReserved = async () =>
      (await getAvailableInventory(day, day, { payload })).find((i) => i.itemId === gold)
        ?.reservedQty ?? 0
    const p4 = await createProbe(payload, 'bundle-snapshot', {
      customer,
      status: 'confirmed',
      from: day,
      to: day,
      lines: [{ lineType: 'bundle', bundle: banquet.id, quantity: 1 }],
    })
    const before = await goldReserved()
    const originalLine = must(p4.lineItems[0], 'probe bundle line')
    try {
      await payload.update({
        collection: 'bundles',
        id: banquet.id,
        data: {
          bundleDailyRate: banquet.bundleDailyRate + 100,
          bundleItems: banquet.bundleItems.map((bi) => ({
            id: bi.id,
            item: relationId(bi.item) ?? 0,
            quantityPerBundle:
              relationId(bi.item) === gold ? bi.quantityPerBundle + 10 : bi.quantityPerBundle,
          })),
        },
      })
      const rewritten = await payload.update({
        collection: 'bookings',
        id: p4.id,
        data: { lineItems: [{ lineType: 'bundle', bundle: banquet.id, quantity: 1 }] },
        depth: 0,
      })
      const line = rewritten.lineItems[0]
      check(
        'Bundle edit leaves existing reservations unchanged (contents snapshotted)',
        (await goldReserved()) === before,
        `${before} → ${await goldReserved()} gold chairs reserved`,
      )
      check(
        'Lines rewritten without row ids keep their price snapshot',
        line?.unitPriceSnapshot === originalLine.unitPriceSnapshot,
        `${originalLine.unitPriceSnapshot} → ${line?.unitPriceSnapshot}`,
      )
    } finally {
      await payload.update({
        collection: 'bundles',
        id: banquet.id,
        data: {
          bundleDailyRate: banquet.bundleDailyRate,
          bundleItems: banquet.bundleItems.map((bi) => ({
            id: bi.id,
            item: relationId(bi.item) ?? 0,
            quantityPerBundle: bi.quantityPerBundle,
          })),
        },
      })
    }
  } finally {
    if (duplicateId !== undefined) await payload.delete({ collection: 'bookings', id: duplicateId })
    await deleteProbes(payload)
    const restored = await payload.findByID({ collection: 'items', id: chairs.id, depth: 0 })
    if (restored.totalOwned !== owned || restored.isArchived === true) {
      await payload.update({
        collection: 'items',
        id: chairs.id,
        data: { totalOwned: owned, isArchived: false },
      })
    }
  }
}

async function verifyBookings(
  payload: Payload,
  bookingIds: Booking['id'][],
  createdIds: Set<Booking['id']>,
  itemIds: Map<string, Item['id']>,
): Promise<void> {
  const checks: Check[] = []
  const check: CheckFn = (name, ok, detail) => checks.push({ name, ok, detail })

  // Remove probes left behind by an interrupted earlier run.
  await deleteProbes(payload)

  const bookings = (
    await payload.find({
      collection: 'bookings',
      where: { id: { in: bookingIds } },
      depth: 0,
      pagination: false,
      sort: 'id',
    })
  ).docs
  const [items, bundles] = await Promise.all([
    payload.find({ collection: 'items', depth: 0, pagination: false }),
    payload.find({ collection: 'bundles', depth: 0, pagination: false }),
  ])
  const itemById = new Map(items.docs.map((i) => [i.id, i]))
  const bundleById = new Map(bundles.docs.map((b) => [b.id, b]))
  const goldChairs = must(
    [...itemById.values()].find((i) => i.sku === 'CHR-CHV-GLD'),
    'item CHR-CHV-GLD',
  )

  // 1. Buffer dates and 2. pricing.
  for (const b of bookings) {
    check(
      `${b.bookingNumber} blocked dates = event −1 / +1 day`,
      toDay(b.blockedStartDate) === addDays(toDay(b.eventStartDate), -1) &&
        toDay(b.blockedEndDate) === addDays(toDay(b.eventEndDate), 1),
      `${toDay(b.blockedStartDate)} → ${toDay(b.blockedEndDate)}`,
    )
    const days = rentalDays(toDay(b.eventStartDate), toDay(b.eventEndDate))
    // Snapshots equal the catalog rate only when the booking was just created; on re-runs the
    // catalog may have been edited since, which must NOT change existing snapshots.
    const isNew = createdIds.has(b.id)
    let subtotal = 0
    let linesOk = true
    for (const line of b.lineItems) {
      const snapshot = line.unitPriceSnapshot
      if (typeof snapshot !== 'number') {
        linesOk = false
        continue
      }
      const rate =
        line.lineType === 'bundle'
          ? bundleById.get(relationId(line.bundle) ?? -1)?.bundleDailyRate
          : itemById.get(relationId(line.item) ?? -1)?.dailyRate
      const expected = roundMoney(line.quantity * snapshot * days)
      if ((isNew && snapshot !== rate) || line.lineTotal !== expected) linesOk = false
      subtotal = roundMoney(subtotal + expected)
    }
    const deposit = b.securityDeposit ?? 0
    check(
      `${b.bookingNumber} price snapshots, line totals, subtotal & total`,
      linesOk && b.subtotal === subtotal && b.totalAmount === roundMoney(subtotal + deposit),
      `${days} day(s), subtotal ${b.subtotal}, deposit ${deposit}, total ${b.totalAmount}`,
    )
  }

  // 3. Engine vs independent calculation on the busiest day (the Saturday dinner).
  const dinner = bookings.find((b) => b.seedKey === 'booking:dinner-demo-consulting')
  const busiest = dinner ? toDay(dinner.eventStartDate) : nextWeek().start
  const engine = await getAvailableInventory(busiest, busiest, { payload })
  const expected = await independentAvailability(payload, busiest, busiest)
  const mismatched = engine.filter((i) => {
    const e = expected.get(i.itemId)
    return !e || e.peak !== i.reservedQty + i.maintenanceQty || e.available !== i.availableQty
  })
  check(
    `Engine reservations (direct + exploded bundles) match independent calc on ${busiest}`,
    mismatched.length === 0,
    mismatched.map((m) => m.sku).join(', ') || undefined,
  )

  // 4. Over-capacity confirmation is rejected and rolled back.
  const overQuote = bookings.find((b) => b.seedKey === 'booking:quote-sample-over-capacity')
  if (overQuote && overQuote.status === 'quote') {
    const range = await getAvailableInventory(
      toDay(overQuote.blockedStartDate),
      toDay(overQuote.blockedEndDate),
      { payload },
    )
    const free = range.find((i) => i.itemId === goldChairs.id)?.availableQty
    const expectedMsg = `Insufficient stock for ${goldChairs.name}: requested 200, only ${free} available between ${toDay(overQuote.blockedStartDate)} and ${toDay(overQuote.blockedEndDate)}`
    const { status, message } = await captureError(() =>
      confirmBookingWithLock(payload, overQuote.id),
    )
    const after = await payload.findByID({ collection: 'bookings', id: overQuote.id, depth: 0 })
    check(
      `Over-capacity confirm of ${overQuote.bookingNumber} throws 409 with shortfalls`,
      status === 409 && message.includes(expectedMsg),
      message,
    )
    check(`${overQuote.bookingNumber} rolled back (still a quote)`, after.status === 'quote')
  }

  // 5. Concurrency: two quotes that each fit alone but not together, confirmed in parallel.
  if (dinner) {
    const window = [toDay(dinner.blockedStartDate), toDay(dinner.blockedEndDate)] as const
    const freeChairs = async () =>
      (await getAvailableInventory(...window, { payload })).find((i) => i.itemId === goldChairs.id)
        ?.availableQty ?? 0
    const available = await freeChairs()
    const each = Math.floor(available / 2) + 1
    const customer = must(relationId(dinner.customer), 'dinner customer')
    const probe = (key: string) =>
      createProbe(payload, key, {
        customer,
        status: 'quote',
        from: toDay(dinner.eventStartDate),
        to: toDay(dinner.eventEndDate),
        lines: [{ lineType: 'item', item: goldChairs.id, quantity: each }],
      })
    try {
      const q1 = await probe('concurrency-1')
      const q2 = await probe('concurrency-2')
      const results = await Promise.allSettled([
        confirmBookingWithLock(payload, q1.id),
        confirmBookingWithLock(payload, q2.id),
      ])
      const won = results.filter((r) => r.status === 'fulfilled').length
      const lost = results.filter(
        (r) => r.status === 'rejected' && r.reason instanceof APIError && r.reason.status === 409,
      ).length
      check(
        `Concurrent confirms of 2 × ${each} chairs (${available} free): exactly one succeeds`,
        won === 1 && lost === 1,
        `${won} confirmed, ${lost} rejected`,
      )
    } finally {
      await deleteProbes(payload)
    }
    const restored = await freeChairs()
    check(
      'Probe bookings removed; availability restored',
      restored === available,
      `${restored} available`,
    )

    // 6. Per-day peak, stock-reduction guard, buffer persistence and snapshots.
    await verifyEngineRules(payload, check, customer, itemIds)
  }

  // Report.
  const pad = (v: string | number, n: number) => String(v).padStart(n)
  const report = [
    'Bookings:',
    ...bookings.map(
      (b) =>
        `  ${String(b.bookingNumber).padEnd(14)}${b.status.padEnd(11)} event ${toDay(b.eventStartDate)}→${toDay(b.eventEndDate)}  blocked ${toDay(b.blockedStartDate)}→${toDay(b.blockedEndDate)}  subtotal ${pad(b.subtotal ?? 0, 7)}  total ${pad(b.totalAmount ?? 0, 7)}`,
    ),
    '',
    `Availability on ${busiest}:`,
    `  ${'SKU'.padEnd(14)}${'Item'.padEnd(26)}${pad('Owned', 6)}${pad('Rsvd', 6)}${pad('Maint', 6)}${pad('Avail', 6)}`,
    ...engine
      .filter((i) => i.reservedQty || i.maintenanceQty)
      .map(
        (i) =>
          `  ${i.sku.padEnd(14)}${i.name.slice(0, 25).padEnd(26)}${pad(i.totalOwned, 6)}${pad(i.reservedQty, 6)}${pad(i.maintenanceQty, 6)}${pad(i.availableQty, 6)}`,
      ),
    '',
    'Checks:',
    ...checks.map((c) => `  ${c.ok ? '✓' : '✗'} ${c.name}${c.detail ? `  [${c.detail}]` : ''}`),
  ]
  payload.logger.info(report.join('\n'))
  if (checks.some((c) => !c.ok)) throw new Error('Booking verification failed.')
}

async function seed(): Promise<void> {
  const password = process.env.SEED_PASSWORD
  if (!password && process.env.NODE_ENV === 'production') {
    throw new Error('SEED_PASSWORD must be set when seeding in production.')
  }

  // Local API with default overrideAccess: true — trusted server-side seeding.
  const payload = await getPayload({ config })

  const { counts: roleCounts, bySlug: roleIds } = await seedRoles(payload)
  const userCounts = await seedUsers(payload, password ?? 'password123', roleIds)
  const { counts: categoryCounts, byName } = await seedCategories(payload)
  const { counts: itemCounts, bySku } = await seedItems(payload, byName)
  const bundleCounts = await seedBundles(payload, bySku)
  const maintenanceCounts = await seedMaintenance(payload, bySku)
  const { counts: customerCounts, byEmail } = await seedCustomers(payload)
  const {
    counts: bookingCounts,
    ids: bookingIds,
    createdIds,
  } = await seedBookingsData(payload, byEmail, bySku)

  const line = (label: string, c: Counts) =>
    `  ${label.padEnd(11)} ${c.created} created, ${c.skipped} already existed`
  payload.logger.info(
    [
      'Seed complete:',
      line('Roles', roleCounts),
      line('Users', userCounts),
      line('Categories', categoryCounts),
      line('Items', itemCounts),
      line('Bundles', bundleCounts),
      line('Maintenance', maintenanceCounts),
      line('Customers', customerCounts),
      line('Bookings', bookingCounts),
      password
        ? ''
        : '  (users created with default password "password123"; set SEED_PASSWORD to override)',
    ]
      .filter(Boolean)
      .join('\n'),
  )

  // Verification temporarily mutates live data (probe bookings, bundle/item edits), so never
  // run it against production unless explicitly asked to.
  if (process.env.NODE_ENV === 'production' && !process.argv.slice(2).includes('verify')) {
    payload.logger.info('Skipping verification in production (`npm run seed -- verify` forces it).')
    return
  }
  await verifyAvailability(payload)
  await verifyBookings(payload, bookingIds, createdIds, bySku)
}

try {
  await seed()
  process.exit(0)
} catch (error) {
  console.error(error)
  process.exit(1)
}
