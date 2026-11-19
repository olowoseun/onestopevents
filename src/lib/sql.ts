/**
 * Shared helpers for the raw-SQL services (availability, analytics, inventory).
 *
 * Everything is parameterized through Drizzle's `sql` template; never interpolate strings
 * with `sql.raw`.
 */
import { getPayload, type Payload, type PayloadRequest } from 'payload'
import { sql } from '@payloadcms/db-postgres'

import config from '@payload-config'
import { getDb, type Db } from './db'

export type SqlFragment = ReturnType<typeof sql>
export type Row = Record<string, unknown>

export type DbOptions = {
  /** Reuse an existing Payload instance (defaults to `req.payload` or `getPayload`). */
  payload?: Payload
  /** Run queries inside this request's DB transaction, if one is active. */
  req?: PayloadRequest
}

/** The request's transaction connection if one is active, else the shared pool. */
export const resolveDb = async ({ payload, req }: DbOptions = {}): Promise<Db> =>
  getDb(payload ?? req?.payload ?? (await getPayload({ config })), req)

export const rows = async (db: Db, query: SqlFragment): Promise<Row[]> =>
  (await db.execute(query)).rows

/** Numeric column value (pg returns `numeric`/`bigint` as strings); non-finite → 0. */
export const num = (value: unknown): number => {
  const n = typeof value === 'number' ? value : Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

export const str = (value: unknown): string => (value == null ? '' : String(value))

/** `a, b, c` as bound parameters, for `IN (…)`. Callers must handle empty lists. */
export const sqlList = (values: readonly (string | number)[]): SqlFragment =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  )

const SNAPSHOT_TABLE = sql.identifier('bookings_line_items_bundle_components_snapshot')

/**
 * CLAUDE.md Core Domain Rule 4, in one place: explodes booking lines into per-item units.
 *
 * `cte` names a CTE with columns `line_id, line_type, item_id, bundle_id, quantity`.
 * Returns rows `(line_id, item_id, units)`:
 * - item lines → the item × quantity;
 * - bundle lines → the contents snapshotted on the line (`bundleComponentsSnapshot`), or the
 *   bundle's current `bundleItems` for lines saved before snapshots existed.
 *
 * Use it as a CTE body: sql`WITH lines AS (…), exploded AS (${explodeLines('lines')})`.
 */
export const explodeLines = (cte: string): SqlFragment => {
  const lines = sql.identifier(cte)
  return sql`
  SELECT l.line_id, l.item_id, l.quantity AS units
  FROM ${lines} l
  WHERE l.line_type::text = 'item' AND l.item_id IS NOT NULL
  UNION ALL
  SELECT l.line_id, cs.item_id, l.quantity * cs.quantity_per_bundle
  FROM ${lines} l
  JOIN ${SNAPSHOT_TABLE} cs ON cs._parent_id = l.line_id
  WHERE l.line_type::text = 'bundle'
  UNION ALL
  SELECT l.line_id, bi.item_id, l.quantity * bi.quantity_per_bundle
  FROM ${lines} l
  JOIN bundles_bundle_items bi ON bi._parent_id = l.bundle_id
  WHERE l.line_type::text = 'bundle'
    AND NOT EXISTS (SELECT 1 FROM ${SNAPSHOT_TABLE} cs WHERE cs._parent_id = l.line_id)
`
}
