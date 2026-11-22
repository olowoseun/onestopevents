/**
 * Single source of truth for the Roles permissions matrix.
 *
 * The `Roles` collection fields, the admin comparison matrix, the `hasPermission` types and
 * the default matrices for the built-in system roles are all derived from this definition,
 * so adding an action here (then `npm run generate:types` + a migration) is the only change
 * needed to introduce a new permission.
 */
import type { Role } from '@/payload-types'

type ActionDefinition = { label: string; description?: string }
type ResourceDefinition = {
  label: string
  description?: string
  actions: Record<string, ActionDefinition>
}

export const PERMISSION_DEFINITIONS = {
  items: {
    label: 'Items',
    description: 'Rental catalog items (chairs, tables, canopies…).',
    actions: {
      canRead: { label: 'Read', description: 'Includes stock counts and archived items.' },
      canCreate: {
        label: 'Create & edit details',
        description: 'Create items and edit name, SKU, category, images and archive state.',
      },
      canUpdateStock: { label: 'Update stock', description: 'Edit totalOwned.' },
      canUpdatePricing: {
        label: 'Update pricing',
        description: 'Edit dailyRate, weekendRate, replacementCost and bundle rates.',
      },
      canDelete: { label: 'Delete' },
    },
  },
  bundles: {
    label: 'Bundles',
    description: 'Packages of items rented together.',
    actions: {
      canRead: { label: 'Read', description: 'Includes inactive bundles.' },
      canCreate: { label: 'Create' },
      canUpdate: { label: 'Update' },
      canDelete: { label: 'Delete' },
    },
  },
  categories: {
    label: 'Categories',
    description: 'Catalog categories (always publicly readable on the storefront).',
    actions: {
      canRead: { label: 'Read' },
      canCreate: { label: 'Create' },
      canUpdate: { label: 'Update' },
      canDelete: { label: 'Delete' },
    },
  },
  maintenance: {
    label: 'Maintenance',
    description: 'Maintenance holdbacks that reduce availability.',
    actions: {
      canRead: { label: 'Read' },
      canCreate: { label: 'Create' },
      canUpdate: { label: 'Update' },
      canDelete: { label: 'Delete' },
    },
  },
  customers: {
    label: 'Customers',
    actions: {
      canRead: { label: 'Read' },
      canCreate: { label: 'Create' },
      canUpdate: { label: 'Update' },
      canDelete: { label: 'Delete', description: 'Customers with bookings can never be deleted.' },
    },
  },
  bookings: {
    label: 'Bookings',
    actions: {
      canRead: { label: 'Read' },
      canCreate: { label: 'Create quotes' },
      canEditQuoteDetails: {
        label: 'Edit quote details',
        description:
          'Edit customer, dates, line items and deposit on quote/confirmed bookings, and cancel quotes.',
      },
      canConfirmBooking: {
        label: 'Confirm bookings',
        description: 'Move quote → confirmed (or create bookings already confirmed).',
      },
      canManageDispatch: {
        label: 'Manage dispatch',
        description: 'Move confirmed → dispatched → returned.',
      },
      canDelete: { label: 'Delete quotes', description: 'Only Super Admin can delete non-quotes.' },
    },
  },
  analytics: {
    label: 'Analytics',
    actions: {
      canViewDashboard: { label: 'View dashboard' },
      canViewRevenue: {
        label: 'View revenue',
        description: 'Financial KPIs are masked when unchecked.',
      },
    },
  },
  adminSecurity: {
    label: 'Admin & Security',
    actions: {
      canManageUsers: { label: 'Manage users', description: 'Create, delete and assign roles.' },
      canManageRoles: { label: 'Manage roles', description: 'Create, edit and delete roles.' },
    },
  },
} as const satisfies Record<string, ResourceDefinition>

export type PermissionResource = keyof typeof PERMISSION_DEFINITIONS
export type PermissionAction<R extends PermissionResource = PermissionResource> =
  keyof (typeof PERMISSION_DEFINITIONS)[R]['actions'] & string

/** `[resource, action]` pair, e.g. `['bookings', 'canConfirmBooking']`. */
export type PermissionRef = {
  [R in PermissionResource]: readonly [R, PermissionAction<R>]
}[PermissionResource]

/** A complete permissions matrix (every action of every resource). */
export type PermissionMatrix = {
  [R in PermissionResource]: { [A in PermissionAction<R>]: boolean }
}

/** Any subset of a matrix, e.g. for custom roles in tests. */
export type PartialPermissionMatrix = {
  [R in PermissionResource]?: { [A in PermissionAction<R>]?: boolean }
}

/* Compile-time guard: the generated `Role['permissions']` must have exactly these actions. */
type GeneratedPermissions = NonNullable<Role['permissions']>
type GeneratedShape = { [R in keyof GeneratedPermissions]-?: keyof NonNullable<GeneratedPermissions[R]> }
type DefinedShape = { [R in PermissionResource]: PermissionAction<R> }
type AssertTrue<T extends true> = T
export type PermissionsMatchGeneratedTypes = AssertTrue<
  [GeneratedShape, DefinedShape] extends [DefinedShape, GeneratedShape] ? true : false
>

export const PERMISSION_RESOURCES = Object.keys(PERMISSION_DEFINITIONS) as PermissionResource[]

export const permissionActions = <R extends PermissionResource>(resource: R): PermissionAction<R>[] =>
  Object.keys(PERMISSION_DEFINITIONS[resource].actions) as PermissionAction<R>[]

/** Builds a full matrix with every action set to `value`, then applies `overrides`. */
export function buildPermissionMatrix(
  overrides: PartialPermissionMatrix = {},
  value = false,
): PermissionMatrix {
  const matrix: Record<string, Record<string, boolean>> = {}
  for (const resource of PERMISSION_RESOURCES) {
    const actions: Record<string, boolean> = {}
    for (const action of permissionActions(resource)) {
      const override: boolean | undefined = (overrides[resource] as Record<string, boolean | undefined> | undefined)?.[action]
      actions[action] = override ?? value
    }
    matrix[resource] = actions
  }
  return matrix as PermissionMatrix
}

/* ───────────────────────────── system roles ───────────────────────────── */

export const SUPER_ADMIN_SLUG = 'super_admin'

export const SYSTEM_ROLE_SLUGS = ['super_admin', 'warehouse_manager', 'sales_agent'] as const
export type SystemRoleSlug = (typeof SYSTEM_ROLE_SLUGS)[number]

export const isSystemRoleSlug = (slug: string): slug is SystemRoleSlug =>
  (SYSTEM_ROLE_SLUGS as readonly string[]).includes(slug)

export type SystemRoleDefinition = {
  slug: SystemRoleSlug
  name: string
  description: string
  permissions: PermissionMatrix
}

/**
 * Default matrices, matching the RBAC matrix in CLAUDE.md. Seeded with `isSystemRole: true`;
 * admins may later customise everything except Super Admin's role/user management.
 */
export const SYSTEM_ROLES: readonly SystemRoleDefinition[] = [
  {
    slug: 'super_admin',
    name: 'Super Admin',
    description: 'Full access to everything, including users, roles, pricing and hard deletes.',
    permissions: buildPermissionMatrix({}, true),
  },
  {
    slug: 'warehouse_manager',
    name: 'Warehouse Manager',
    description:
      'Runs the warehouse: reads everything, adjusts stock, logs maintenance and moves bookings through dispatch and return. Cannot edit pricing or delete records.',
    permissions: buildPermissionMatrix({
      items: { canRead: true, canUpdateStock: true },
      bundles: { canRead: true },
      categories: { canRead: true },
      maintenance: { canRead: true, canCreate: true, canUpdate: true },
      customers: { canRead: true },
      bookings: { canRead: true, canManageDispatch: true },
      analytics: { canViewDashboard: true },
    }),
  },
  {
    slug: 'sales_agent',
    name: 'Sales Agent',
    description:
      'Manages customers and quotes: full customer CRUD, creates and confirms bookings. Cannot edit catalog stock or pricing, manage users, or delete confirmed bookings.',
    permissions: buildPermissionMatrix({
      items: { canRead: true },
      bundles: { canRead: true },
      categories: { canRead: true },
      maintenance: { canRead: true },
      customers: { canRead: true, canCreate: true, canUpdate: true, canDelete: true },
      bookings: {
        canRead: true,
        canCreate: true,
        canEditQuoteDetails: true,
        canConfirmBooking: true,
        canDelete: true,
      },
      analytics: { canViewDashboard: true },
    }),
  },
]
