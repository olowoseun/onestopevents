/**
 * Business rules for the `Roles` collection: system-role bootstrapping, deletion and lockout
 * guards, and the read-only comparison matrix shown on the Roles list page.
 */
import { APIError, ValidationError, type Payload, type PayloadRequest } from 'payload'

import {
  PERMISSION_DEFINITIONS,
  PERMISSION_RESOURCES,
  permissionActions,
  SUPER_ADMIN_SLUG,
  SYSTEM_ROLES,
  type PermissionResource,
} from '@/access/permissions'
import { isSuperAdminRequest, roleHasPermission } from '@/access/roles'
import { relationId } from '@/lib/relations'
import type { Role } from '@/payload-types'

/* ───────────────────────────── system roles ───────────────────────────── */

/**
 * Makes sure the built-in roles exist (matched by slug) and returns their IDs by slug.
 * Existing roles are left as admins configured them unless `resetPermissions` is set (tests
 * use it to restore the defaults). Runs with `overrideAccess`: trusted server code only.
 */
export async function ensureSystemRoles(
  payload: Payload,
  options: { req?: PayloadRequest; resetPermissions?: boolean } = {},
): Promise<Map<string, Role['id']>> {
  const { req, resetPermissions = false } = options
  const ids = new Map<string, Role['id']>()
  for (const def of SYSTEM_ROLES) {
    const { docs } = await payload.find({
      collection: 'roles',
      where: { slug: { equals: def.slug } },
      limit: 1,
      depth: 0,
      overrideAccess: true,
      req,
    })
    const existing = docs[0]
    if (!existing) {
      const created = await payload.create({
        collection: 'roles',
        data: { ...def, isSystemRole: true },
        overrideAccess: true,
        req,
      })
      ids.set(def.slug, created.id)
      continue
    }
    if (resetPermissions || !existing.isSystemRole) {
      await payload.update({
        collection: 'roles',
        id: existing.id,
        data: resetPermissions ? { ...def, isSystemRole: true } : { isSystemRole: true },
        overrideAccess: true,
        req,
      })
    }
    ids.set(def.slug, existing.id)
  }
  return ids
}

/* ───────────────────────────── slugs ───────────────────────────── */

/** `"Junior Coordinator"` → `junior_coordinator`. */
export const toRoleSlug = (value: string): string =>
  value
    .toLowerCase()
    .trim()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')

export const ROLE_SLUG_PATTERN = /^[a-z][a-z0-9_]*$/

/* ───────────────────────────── guards ───────────────────────────── */

/**
 * Refuses to delete built-in roles, or roles still assigned to users (their `role` is
 * required, so deleting would orphan them).
 */
export async function assertRoleDeletable(req: PayloadRequest, id: Role['id']): Promise<void> {
  const role = await req.payload.findByID({
    collection: 'roles',
    id,
    depth: 0,
    overrideAccess: true,
    disableErrors: true,
    req,
  })
  if (!role) return
  if (role.isSystemRole) {
    throw new APIError(`"${role.name}" is a built-in system role and cannot be deleted.`, 403, undefined, true)
  }
  const { totalDocs } = await req.payload.count({
    collection: 'users',
    where: { role: { equals: id } },
    overrideAccess: true,
    req,
  })
  if (totalDocs > 0) {
    throw new APIError(
      `"${role.name}" is assigned to ${totalDocs} user${totalDocs === 1 ? '' : 's'}. Reassign them before deleting this role.`,
      409,
      undefined,
      true,
    )
  }
}

/** Permissions the Super Admin role must always keep (otherwise nobody could fix RBAC). */
const LOCKOUT_PERMISSIONS = ['canManageRoles', 'canManageUsers'] as const

/**
 * Throws if a write would leave the `super_admin` role without user/role management.
 * `data` may be partial (an update): unset values fall back to `original`.
 */
export function assertNoAdminLockout(
  data: Partial<Pick<Role, 'slug' | 'permissions'>>,
  original?: Pick<Role, 'slug' | 'permissions'>,
): void {
  const slug = original?.slug ?? data.slug
  if (slug !== SUPER_ADMIN_SLUG) return
  const errors = LOCKOUT_PERMISSIONS.flatMap((action) => {
    const value =
      data.permissions?.adminSecurity?.[action] ?? original?.permissions?.adminSecurity?.[action]
    return value === true
      ? []
      : [
          {
            path: `permissions.adminSecurity.${action}`,
            message: `Super Admin must keep "${PERMISSION_DEFINITIONS.adminSecurity.actions[action].label}" to prevent an admin lockout.`,
          },
        ]
  })
  if (errors.length > 0) throw new ValidationError({ collection: 'roles', errors })
}

/**
 * Only a Super Admin may grant the Super Admin role; otherwise a user manager could promote
 * themselves (or anyone) to full, unrestricted access. Trusted server code (no user) may.
 */
export async function assertCanAssignRole(
  req: PayloadRequest,
  roleValue: unknown,
): Promise<void> {
  if (!req.user) return
  const roleId = relationId(roleValue as Role | Role['id'] | null | undefined)
  if (roleId === undefined) return
  const role = await req.payload.findByID({
    collection: 'roles',
    id: roleId,
    depth: 0,
    overrideAccess: true,
    disableErrors: true,
    req,
  })
  if (role?.slug === SUPER_ADMIN_SLUG && !(await isSuperAdminRequest(req))) {
    throw new APIError('Only a Super Admin can assign the Super Admin role.', 403, undefined, true)
  }
}

/* ───────────────────────────── comparison matrix ───────────────────────────── */

export type PermissionsOverview = {
  roles: { id: Role['id']; name: string; slug: string; isSystemRole: boolean }[]
  sections: {
    resource: PermissionResource
    label: string
    rows: { action: string; label: string; granted: boolean[] }[]
  }[]
}

/**
 * Shapes roles into a resource × action grid (one `granted` column per role) for the
 * read-only comparison table. Super Admin shows every permission as granted, matching
 * `hasPermission`'s bypass.
 */
export function buildPermissionsOverview(
  roles: Pick<Role, 'id' | 'name' | 'slug' | 'isSystemRole' | 'permissions'>[],
): PermissionsOverview {
  return {
    roles: roles.map(({ id, name, slug, isSystemRole }) => ({
      id,
      name,
      slug,
      isSystemRole: isSystemRole === true,
    })),
    sections: PERMISSION_RESOURCES.map((resource) => {
      const definition = PERMISSION_DEFINITIONS[resource]
      const actions: Record<string, { label: string }> = definition.actions
      return {
        resource,
        label: definition.label,
        rows: permissionActions(resource).map((action) => ({
          action,
          label: actions[action]?.label ?? action,
          granted: roles.map((role) => roleHasPermission(role, resource, action)),
        })),
      }
    }),
  }
}
