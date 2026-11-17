import { APIError, type Payload, type PayloadRequest } from 'payload'
import type { PostgresAdapter } from '@payloadcms/db-postgres'

/** Minimal Drizzle surface used for raw parameterized SQL. */
export type Db = Pick<PostgresAdapter['drizzle'], 'execute'>

const adapterOf = (payload: Payload): PostgresAdapter => payload.db as unknown as PostgresAdapter

/** The request's transaction session if one is active, else the shared Drizzle pool. */
export const getDb = async (payload: Payload, req?: PayloadRequest): Promise<Db> => {
  const adapter = adapterOf(payload)
  if (req?.transactionID) {
    const session = adapter.sessions[await req.transactionID]
    if (session) return session.db
  }
  return adapter.drizzle
}

/**
 * The request's transaction session. Throws if there isn't one, for operations that
 * are only safe inside a transaction (e.g. advisory locks).
 */
export const requireTransactionDb = async (payload: Payload, req: PayloadRequest): Promise<Db> => {
  const session = req.transactionID
    ? adapterOf(payload).sessions[await req.transactionID]
    : undefined
  if (!session) {
    throw new APIError('This operation must run inside a database transaction.', 500)
  }
  return session.db
}
