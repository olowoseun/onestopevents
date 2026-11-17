/**
 * Baselines an existing database for migrations.
 *
 * Databases created before migrations existed (e.g. Neon branches built by dev schema push)
 * already have every table, so the initial migration's `CREATE TABLE`s would fail with
 * "relation already exists" when production applies `prodMigrations` on boot. This script
 * records the migrations as already applied, without running them.
 *
 * Usage (point DATABASE_URL at the target branch first):
 *   npm run migrate:baseline           # dry run: reports what it would do
 *   npm run migrate:baseline -- apply  # records the migrations
 * (`payload run` drops `--flags`, so the switch is the positional word `apply`.)
 *
 * Don't follow up with `payload migrate` on a dev-push database: it sees the dev-push marker
 * and prompts to run migrations with data loss. Use `payload migrate:status` to confirm.
 *
 * Safety:
 * - Refuses an empty database (run `npm run migrate` there instead).
 * - Refuses if any table the current config expects is missing, i.e. the schema is not
 *   actually up to date. Bring it up to date first (e.g. dev push from this commit).
 * - Runs with PAYLOAD_MIGRATING=true so connecting neither pushes the dev schema nor runs
 *   `prodMigrations`.
 */
import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { sql } from '@payloadcms/db-postgres'
import { getPayload } from 'payload'

import config from '@payload-config'
import { migrations } from '@/migrations'

async function baseline(): Promise<void> {
  if (process.env.PAYLOAD_MIGRATING !== 'true') {
    throw new Error('Run via `npm run migrate:baseline` (needs PAYLOAD_MIGRATING=true).')
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Unset NODE_ENV=production: it would run prodMigrations while connecting.')
  }
  const apply = process.argv.slice(2).includes('apply')

  const payload = await getPayload({ config })
  const adapter = payload.db as unknown as PostgresAdapter
  const db = adapter.drizzle

  const existing = new Set(
    (
      await db.execute(sql`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = current_schema()
      `)
    ).rows.map((r) => String(r.table_name)),
  )
  if (!existing.has('users')) {
    throw new Error('This database is empty: run `npm run migrate` instead of baselining.')
  }
  const expected = Object.keys(adapter.tables)
  const missing = expected.filter((t) => !existing.has(t))
  if (missing.length > 0) {
    throw new Error(
      `Schema is not up to date; missing tables: ${missing.join(', ')}. Refusing to baseline.`,
    )
  }

  const recorded = new Set(
    (
      await payload.find({ collection: 'payload-migrations', pagination: false, depth: 0 })
    ).docs.map((d) => d.name),
  )
  const pending = migrations.filter((m) => !recorded.has(m.name))
  if (pending.length === 0) {
    payload.logger.info('All migrations are already recorded. Nothing to do.')
    return
  }

  payload.logger.info(
    `${apply ? 'Recording' : 'Would record'} ${pending.length} migration(s) as applied (batch 1):\n${pending
      .map((m) => `  - ${m.name}`)
      .join('\n')}${apply ? '' : '\nRe-run with `npm run migrate:baseline -- apply` to write.'}`,
  )
  if (!apply) return
  for (const m of pending) {
    await payload.create({ collection: 'payload-migrations', data: { name: m.name, batch: 1 } })
  }
  payload.logger.info('Baseline complete. Production boots will now only apply newer migrations; check with `payload migrate:status`.')
}

try {
  await baseline()
  process.exit(0)
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
