
# Project Context: Event Equipment Rental CMS & Storefront

You are building a modern, full-stack event equipment rental platform (chairs, tables, canopies, cutlery, cooking accessories) with a public quote catalog (`/`) and an internal CMS + Analytics dashboard (`/admin`).

## Tech Stack
- **Framework:** Next.js (App Router) + TypeScript (Strict Mode)
- **CMS & Admin Panel:** Payload CMS 3.x (`@payloadcms/next`, `@payloadcms/db-postgres`)
- **Database:** PostgreSQL (Neon) accessed via Payload Local API and Drizzle ORM (`payload.db.drizzle`)
- **Storage:** S3-compatible object storage (`@payloadcms/storage-s3`)
- **UI & Styling:** Tailwind CSS, `shadcn/ui`, and `lucide-react` (Recharts/Tremor for admin analytics)

## Core Domain Rules (CRITICAL — NEVER VIOLATE)
1. **Dynamic Date-Based Availability Only:** NEVER decrement `totalOwned` on an `Item` when a booking is created or confirmed. Availability is always calculated dynamically across overlapping date ranges:
   `Available = totalOwned - (Overlapping Confirmed/Dispatched Bookings + Unresolved Maintenance Holdbacks)`.
2. **Buffer Windows (`blockedPeriod`):** Every booking has `eventStartDate` and `eventEndDate`, plus a `blockedStartDate` and `blockedEndDate` (defaulting to +1 day before and +1 day after for transit/cleaning) used for overlap collision checks.
3. **Price Snapshots:** Booking line items MUST copy `dailyRate` into a `unitPriceSnapshot` field when created so future catalog price edits never mutate historical quotes or invoices.
4. **Bundle Stock Explosion:** Bundles (`Bundles` collection) do not hold independent stock counts; their availability is bottlenecked by the lowest available ratio of their underlying `bundleItems`.
5. **Concurrency Safety:** When transitioning a booking status from `quote` to `confirmed`, availability validation and status mutation must run inside a PostgreSQL transaction (`BEGIN ... COMMIT`) to prevent double-booking race conditions.

## Role-Based Access Control (RBAC) Matrix
Every Payload collection and sensitive field must enforce these three roles (`user.role`):
- **`super_admin`:** Full CRUD on all collections, user management, pricing edits, and hard deletes.
- **`warehouse_manager`:** Read all; create/update `ItemMaintenance`; update `totalOwned` on `Items`; update `Bookings` status (`confirmed` -> `dispatched` -> `returned`). CANNOT edit pricing (`dailyRate`, `weekendRate`, `replacementCost`) or delete records.
- **`sales_agent`:** Read catalog (`Items`, `Bundles`, `Categories`); full CRUD on `Customers`; create/update `Bookings` in `quote` or `confirmed` status. CANNOT edit `Items` stock/pricing, manage `Users`, or delete confirmed bookings.

## Coding & Architecture Standards
- **Server-First:** Use Next.js Server Components and Server Actions for public storefront data fetching. Never expose database credentials or bypass Payload access control on the client.
- **Service Layer:** Keep business logic out of React components and Payload hooks. Place reusable logic in `src/services/` (`availability.ts`, `pricing.ts`, `bookings.ts`).
- **Type Safety:** Whenever ANY Payload collection config changes, immediately run `npm run generate:types` to update `src/payload-types.ts`. Never use `any`.
- **File Naming:** Use `kebab-case` for files/folders (`src/collections/item-maintenance.ts`) and `PascalCase` for React components.

# Claude Code

This project uses the Payload CMS skill at `.claude/skills/payload/`.
Start with `.claude/skills/payload/SKILL.md` for a quick reference, then see `.claude/skills/payload/reference/` for detailed docs.

## Git Hygiene
- Never stage or commit `.env`, `.env.*`, or local database dumps.
- After completing a milestone and verifying `npx tsc --noEmit` passes, summarize all modified files so the user can review `git diff` before committing.

## Testing & Definition of Done (MANDATORY)
1. **No Feature Without Tests:** Every new feature, collection, hook, Server Action, or service function MUST include a corresponding Vitest integration test in `tests/` before the task is considered complete.
2. **What to Test:**
   - **Happy paths:** Expected inputs, calculations, and state transitions.
   - **Edge cases & validation:** Boundary dates, zero/negative quantities, and invalid state transitions.
   - **RBAC permissions:** Explicitly test with `overrideAccess: false` using `super_admin`, `warehouse_manager`, `sales_agent`, and unauthenticated users (`user: undefined`).
3. **Database Isolation:** Always use `tests/helpers/payload-test-env.ts` (`resetTestDatabase()` and factory helpers) so tests remain deterministic and isolated.
4. **Verification Gate:** Before concluding any task or summarizing your work, you MUST run `npm run generate:types && npx tsc --noEmit && npm test`. If any test fails, fix the underlying code and re-run until the entire suite passes green.