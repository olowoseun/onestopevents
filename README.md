# OneStopEvents

An event equipment rental platform for businesses that hire out chairs, tables, canopies, cutlery and cooking gear. It has two parts:

- **Public storefront (`/`):** customers browse the catalog, check live availability for their event dates and request a quote.
- **Staff back office (`/admin`):** a Payload CMS admin panel where staff manage inventory, customers and bookings. It includes a rental analytics dashboard and role-based permissions.

Availability is always worked out from booking dates; stock counts are never decremented. That means the same chair can be rented again as soon as its previous booking (plus a transit and cleaning buffer) is over.

---

## Contents

- [Features](#features)
- [How it works](#how-it-works)
- [Roles & permissions](#roles--permissions)
- [Tech stack](#tech-stack)
- [Getting started](#getting-started)
- [Environment variables](#environment-variables)
- [Scripts](#scripts)
- [Database & migrations](#database--migrations)
- [Testing](#testing)
- [Project structure](#project-structure)
- [Media uploads](#media-uploads)
- [Roadmap & known limitations](#roadmap--known-limitations)
- [License](#license)

---

## Features

### Public storefront

- Catalog of items and bundles, grouped and filterable by category.
- Live availability for the customer's chosen event dates, including the transit/cleaning buffer.
- Bundles (e.g. "Wedding package": a canopy, 80 chairs and 10 tables) that are available only when all of their components are.
- A quote cart with quantity steppers, plus a quote request form.
- Server-side validation of every quote request with zod. The availability check runs again when the quote is submitted, and a successful submission creates (or reuses) a customer record and a booking in `quote` status.
- Limits for anonymous visitors: availability can be checked up to 90 days at a time, and a single event can last at most 88 days, so its buffered window still fits.

### Back office (`/admin`)

- Collections for **Items**, **Bundles**, **Categories**, **Media**, **Item Maintenance**, **Customers**, **Bookings**, **Users** and **Roles**.
- A **rental dashboard** on the admin home page with:
  - KPIs (revenue figures are hidden from roles without the "view revenue" permission)
  - Utilisation by category, as a chart
  - An upcoming logistics schedule (dispatches, pickups and overdue pickups)
- **Maintenance holdbacks:** units logged as damaged or under repair are removed from availability until the holdback is resolved.
- **Database-backed roles:** a permission matrix for each role, editable in the admin panel. There are three built-in system roles, you can add custom roles, and safeguards keep Super Admins from being locked out.
- Booking numbers, price snapshots and totals are generated automatically.

---

## How it works

### Availability

For any item and date range:

```
available = totalOwned
          − units on overlapping confirmed or dispatched bookings
          − units held back by unresolved maintenance
```

- `totalOwned` is only changed when the business physically buys or retires stock. Bookings never change it.
- Bookings in `quote`, `returned` or `cancelled` status don't reserve stock.
- Warehouse staff can't reduce `totalOwned` (or archive an item) below what future confirmed bookings and open maintenance already need.

### Buffer windows

Every booking has event dates (`eventStartDate` → `eventEndDate`) and a wider **blocked window** (`blockedStartDate` → `blockedEndDate`), and the blocked window is what availability checks use.

- By default the window adds 1 day before the event for transit and 1 day after for collection and cleaning.
- Staff can widen the window manually. If the event dates move later, a manually widened window moves with them and keeps its length.

### Pricing and price snapshots

- Each line's total is `quantity × unit price × rental days`. Rental days are counted inclusively, so a same-day event is 1 day.
- A booking's total is the subtotal of its lines plus the security deposit.
- When a line is created, the item's `dailyRate` (or the bundle's `bundleDailyRate`) is copied into `unitPriceSnapshot`. A bundle line also snapshots its components. Later catalog price changes therefore never alter existing quotes or invoices.
- All money is rounded to 2 decimal places, with halves rounded away from zero.

### Bundles

Bundles have no stock of their own. A bundle's availability is limited by its scarcest component. For example, if a bundle needs 8 chairs and only 40 chairs are free, at most 5 bundles are available, even when every other component has more stock.

### Booking lifecycle

```
quote ──► confirmed ──► dispatched ──► returned
  │
  └────► cancelled
```

Invalid status changes are rejected, and each transition is limited to the roles that hold the matching permission.

### Concurrency safety

Moving a booking from `quote` to `confirmed` re-checks availability and changes the status inside a single PostgreSQL transaction. It also takes per-item advisory locks and a row lock on the booking, so two staff members confirming competing bookings at the same moment can't double-book stock. Stock and maintenance edits take the same item locks.

---

## Roles & permissions

Permissions are stored per role as a matrix of `resource → action` flags (see `src/access/permissions.ts`). The three system roles are seeded with these defaults:

| Role | Can | Cannot |
|---|---|---|
| **Super Admin** | Everything: users, roles, pricing, hard deletes | n/a |
| **Warehouse Manager** | Read everything; update item stock (`totalOwned`); create and update maintenance records; move bookings `confirmed → dispatched → returned`; view the dashboard | Edit pricing, manage customers or quotes, delete records |
| **Sales Agent** | Read the catalog and maintenance; full CRUD on customers; create, edit, confirm and delete quotes; view the dashboard | Edit stock or pricing, manage users or roles, delete confirmed bookings |

Super Admins can edit these matrices or create new roles under **Admin → Roles**. The Roles page also shows a side-by-side comparison of every role's permissions.

Two protections always apply:

- A role still assigned to users can't be deleted.
- The Super Admin role always keeps "Manage users" and "Manage roles", and only a Super Admin can grant the Super Admin role.

Unauthenticated visitors can only read the public catalog (active items and bundles, categories and media) through the storefront.

---

## Tech stack

| Layer | Technology |
|---|---|
| Framework | [Next.js](https://nextjs.org) 16 (App Router, Server Components, Server Actions), React 19, TypeScript (strict) |
| CMS / admin | [Payload CMS](https://payloadcms.com) 3 |
| Database | PostgreSQL ([Neon](https://neon.tech) recommended) via `@payloadcms/db-postgres` (Drizzle) |
| UI | Tailwind CSS 4, shadcn/ui (Radix), lucide-react |
| Charts | Recharts |
| Validation | zod |
| Testing | Vitest (integration), Playwright (end-to-end) |

---

## Getting started

### Prerequisites

- Node.js **22.23.5+** (or 24.22.3+ / 26.13.1+, see `engines` in `package.json`)
- npm
- A PostgreSQL database. A free [Neon](https://neon.tech) project works well, and its branches give you separate dev and test databases cheaply.

### 1. Install

```bash
git clone https://github.com/olowoseun/onestopevents.git
cd onestopevents
npm install
```

### 2. Configure

```bash
cp .env.example .env
```

Set `DATABASE_URL` and `PAYLOAD_SECRET` in `.env` (see [Environment variables](#environment-variables)). You can generate a secret with:

```bash
openssl rand -hex 32
```

### 3. Run

```bash
npm run dev
```

In development, Payload pushes the schema to your database automatically.

- Storefront: <http://localhost:3000>
- Admin panel: <http://localhost:3000/admin>

### 4. Seed demo data (optional)

```bash
npm run seed
```

The seed is **idempotent**: it only creates records that don't already exist, so it's safe to run again and never overwrites your edits. It creates:

- The three system roles
- Three staff users:

  | Email | Role |
  |---|---|
  | `admin@rental.test` | Super Admin |
  | `warehouse@rental.test` | Warehouse Manager |
  | `sales@rental.test` | Sales Agent |

  Their password comes from `SEED_PASSWORD`, which defaults to `password123` outside production and is required in production.

- Categories, items, bundles, maintenance holdbacks, customers and bookings across all statuses.

After seeding, the script checks the availability engine end to end. Outside production it does this automatically; to force it, run `npm run seed -- verify`. The check creates temporary probe bookings and briefly edits an item and a bundle, and restores everything afterwards.

If you skip the seed, the first user you create at `/admin` automatically becomes a Super Admin.

### Running offline

The app needs no internet beyond its database: there are no web fonts or CDN assets, and uploaded media is stored on local disk. To work without a connection, point it at a local PostgreSQL instead of Neon:

```bash
npm run offline:setup
```

This script (`scripts/offline-db.sh`):

1. Starts the local PostgreSQL server (Homebrew) if it isn't running.
2. Creates `onestopevents_dev` and `onestopevents_test` if they don't exist.
3. Marks `onestopevents_test` as the test database.
4. Writes `.env.local` and `.env.test.local` with local `DATABASE_URL`s and generated secrets. It never overwrites existing files.

`.env.local` overrides `.env` for the dev server and Payload CLI, and `.env.test.local` takes priority over `.env.test` for tests. Your Neon settings stay untouched. Both files are gitignored, and `npm run offline:setup` writes them for you.

Then run `npm run seed`, `npm run dev` and `npm test` as usual.

- **Data:** the local databases start empty, so the seed gives you demo data. To bring your Neon data, run `pg_dump` while you're still online and restore it locally with `pg_restore`.
- **E2E tests:** Playwright only works offline if its browsers were already installed (`npx playwright install`).
- **Back to Neon:** `rm .env.local .env.test.local`.

---

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | Yes | PostgreSQL connection string. |
| `PAYLOAD_SECRET` | Yes | Secret Payload uses to sign auth tokens. Use a long random string. |
| `SEED_PASSWORD` | Production only | Password for the seeded staff users. |
| `MEDIA_PUBLIC_BASE_URL` | No | Public base URL of a bucket or CDN that serves uploaded media (e.g. `https://media.example.com`), so `next/image` can load images from it. |

Tests read a separate `.env.test` file (template: `.env.test.example`) with its own `DATABASE_URL` and `PAYLOAD_SECRET`. See [Testing](#testing).

> Never commit `.env` or `.env.test`.

---

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the dev server (storefront and admin) on port 3000. |
| `npm run devsafe` | Clear `.next`, then start the dev server. |
| `npm run build` | Production build. |
| `npm run start` | Serve the production build. |
| `npm run lint` | Run ESLint. |
| `npm run seed` | Seed demo data (idempotent). |
| `npm run offline:setup` | Set up a local PostgreSQL and `.local` env overrides for offline work (see [Running offline](#running-offline)). |
| `npm run generate:types` | Regenerate `src/payload-types.ts` from the collection configs. |
| `npm run generate:importmap` | Regenerate the admin import map after adding custom admin components. |
| `npm run migrate` | Apply pending migrations. |
| `npm run migrate:create` | Create a new migration from schema changes. |
| `npm run migrate:baseline` | Mark migrations as already applied on a database built by dev schema push (dry run by default; add `-- apply` to apply). |
| `npm test` | Run the Vitest integration suite. |
| `npm run test:watch` | Vitest in watch mode. |
| `npm run test:int` | Run only `tests/int`. |
| `npm run test:e2e` | Run the Playwright end-to-end tests. |

---

## Database & migrations

- **Development:** Payload pushes schema changes straight to the dev database, so no migration is needed while you iterate.
- **Production:** migrations in `src/migrations` are applied automatically on boot.

When you change a collection config:

```bash
npm run generate:types     # keep src/payload-types.ts in sync
npm run migrate:create     # generate a migration for production
```

If an existing database was built by dev push and its schema is already current, mark the migrations as applied instead of running them:

```bash
npm run migrate:baseline            # dry run: reports what it would do
npm run migrate:baseline -- apply   # records the migrations as applied
```

---

## Testing

The integration suite runs against a real PostgreSQL database through Payload's Local API. Access-control tests run with `overrideAccess: false` as each role and as an anonymous user.

### Set up a test database

Tests **delete all data** in the database they connect to, so they need their own database, never your dev or production one.

1. Create a dedicated test database, e.g. a Neon branch called `test`.
2. Copy `.env.test.example` to `.env.test` and point `DATABASE_URL` at it.
3. Mark the database as a test database. Tests refuse to run without this marker:

   ```sql
   COMMENT ON DATABASE neondb IS 'onestopevents-test-database';
   ```

   If you reset the Neon branch from its parent, run this again.

To run the suite against a local PostgreSQL instead, use `.env.test.local`, which takes priority over `.env.test`. `npm run offline:setup` creates and marks it for you (see [Running offline](#running-offline)).

The test runner also refuses to start if the test env file points at the same database as any other `.env*` file, or if `NODE_ENV` is `production`.

### Run

```bash
npm test            # integration suite (Vitest)
npm run test:e2e    # end-to-end (Playwright)
```

- Test files run one at a time, because they share one database. Each suite resets it with the helpers in `tests/helpers/payload-test-env.ts`.
- Playwright always starts its own dev server on port **3100** against `.env.test`, with a separate build directory. It can run alongside your normal dev server and never touches the dev database.

### What's covered

| Area | File |
|---|---|
| Catalog collections and RBAC | `tests/m1-rbac-catalog.test.ts` |
| Availability engine, buffers, maintenance, bundles | `tests/m2-availability.test.ts` |
| Bookings, status transitions, concurrent confirmation | `tests/m3-bookings-concurrency.test.ts` |
| Dashboard analytics | `tests/m4-analytics.test.ts` |
| Public quote submission | `tests/m5-public-quotes.test.ts`, `tests/public-availability.test.ts` |
| Pricing and money rounding | `tests/pricing.test.ts` |
| Storefront helpers | `tests/storefront-helpers.test.ts` |
| Test env file selection and database guard | `tests/test-env-guard.test.ts` |
| Roles & permissions management | `tests/roles-management-ui.test.ts` |

---

## Project structure

```
src/
├── access/          # Permission matrix, system roles and access-control helpers
├── actions/         # Server Actions used by the storefront (availability, quotes)
├── app/
│   ├── (frontend)/  # Public storefront (/)
│   └── (payload)/   # Payload admin panel (/admin) and REST/GraphQL API (/api)
├── collections/     # Payload collection configs (items, bundles, bookings, roles, …)
├── components/
│   ├── admin/       # Custom admin UI (rental dashboard, permissions overview)
│   ├── storefront/  # Storefront UI (catalog, cart, quote form)
│   └── ui/          # shadcn/ui primitives
├── fields/          # Reusable field definitions (day-only dates, integers)
├── lib/             # Date, formatting, SQL and storefront utilities
├── migrations/      # Production database migrations
├── scripts/         # Maintenance scripts (migration baseline)
├── seed/            # Idempotent demo-data seed
├── services/        # Business logic: availability, bookings, pricing, quotes,
│                    #   inventory, analytics, roles, locks
└── payload.config.ts

tests/
├── helpers/         # Test database guards, reset and factory helpers
├── int/             # Low-level API and test-database checks
├── e2e/             # Playwright tests
└── *.test.ts        # Integration suites
```

Business rules live in `src/services/`. Collection hooks and React components call into the services rather than doing the logic themselves.

---

## Media uploads

Catalog images are uploaded through the **Media** collection in the admin panel and served from `/api/media/file/...`. Anyone can view them, catalog editors can upload, and only Super Admins can delete. If you serve media from a bucket or CDN instead, set `MEDIA_PUBLIC_BASE_URL` so the storefront's `next/image` can load from it.

---

## Roadmap & known limitations

- **Weekend pricing:** items store a `weekendRate`, but totals currently use `dailyRate` for every day.
- **Object storage:** no S3-compatible storage adapter is configured yet, so uploads are stored on the server's filesystem.
- **Email:** no email adapter is configured, so emails (e.g. password resets) are written to the server console.
- **Payments & invoicing:** quotes and bookings track totals and deposits, but there is no payment processing or invoice generation yet.
- **Customer notifications:** customers aren't yet emailed confirmations when they submit a quote.

---

## License

Released under the [MIT License](LICENSE).
