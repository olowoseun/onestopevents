import type { Access, FieldAccess, PayloadRequest } from 'payload'

import type { User } from '@/payload-types'

/**
 * RBAC matrix (see CLAUDE.md):
 * - super_admin:       full CRUD on everything, user management, pricing edits, hard deletes.
 * - warehouse_manager: read all; update `totalOwned` on Items; maintenance & booking status.
 *                      May also edit booking `notes` (dispatch/return notes) on bookings it can
 *                      update. CANNOT edit pricing or delete records.
 * - sales_agent:       read catalog; full CRUD on Customers (customers with bookings can't be
 *                      deleted by anyone); create/update quote/confirmed Bookings and delete
 *                      quotes. CANNOT edit Items stock/pricing, manage Users, or delete
 *                      confirmed bookings.
 *
 * Roles are stored in the JWT (`saveToJWT`), so these checks need no DB queries.
 */
export type Role = User['role']

export const ROLES = [
  'super_admin',
  'warehouse_manager',
  'sales_agent',
] as const satisfies readonly Role[]

export const ROLE_LABELS: Record<Role, string> = {
  super_admin: 'Super Admin',
  warehouse_manager: 'Warehouse Manager',
  sales_agent: 'Sales Agent',
}

type RequestUser = PayloadRequest['user']

export const hasRole = (user: RequestUser, ...roles: Role[]): boolean =>
  Boolean(user && 'role' in user && roles.includes(user.role))

/* ---------- Collection-level access (boolean | Where) ---------- */

export const anyone: Access = () => true

/** Any signed-in staff member with a valid role. */
export const isAuthenticated: Access = ({ req: { user } }) => hasRole(user, ...ROLES)

export const isSuperAdmin: Access = ({ req: { user } }) => hasRole(user, 'super_admin')

export const isWarehouseOrAdmin: Access = ({ req: { user } }) =>
  hasRole(user, 'super_admin', 'warehouse_manager')

export const isSalesOrAdmin: Access = ({ req: { user } }) =>
  hasRole(user, 'super_admin', 'sales_agent')

/* ---------- Field-level access (boolean only) ---------- */

/** Any signed-in staff member (use as `read` to hide internal fields from the public). */
export const fieldIsStaff: FieldAccess = ({ req: { user } }) => hasRole(user, ...ROLES)

export const fieldIsSuperAdmin: FieldAccess = ({ req: { user } }) => hasRole(user, 'super_admin')

export const fieldIsWarehouseOrAdmin: FieldAccess = ({ req: { user } }) =>
  hasRole(user, 'super_admin', 'warehouse_manager')

export const fieldIsSalesOrAdmin: FieldAccess = ({ req: { user } }) =>
  hasRole(user, 'super_admin', 'sales_agent')

/** Spread into a field's `access` to make it writable by super_admin or sales_agent. */
export const salesOrAdminWriteOnly = {
  create: fieldIsSalesOrAdmin,
  update: fieldIsSalesOrAdmin,
} as const

/** Spread into a field's `access` to make it writable by super_admin only. */
export const superAdminWriteOnly = {
  create: fieldIsSuperAdmin,
  update: fieldIsSuperAdmin,
} as const

/** Spread into a field's `access` to make it writable by super_admin or warehouse_manager. */
export const warehouseOrAdminWriteOnly = {
  create: fieldIsWarehouseOrAdmin,
  update: fieldIsWarehouseOrAdmin,
} as const
