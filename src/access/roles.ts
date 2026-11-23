import type { Access, FieldAccess, Payload, PayloadRequest } from 'payload'

import type { Role } from '@/payload-types'
import {
  SUPER_ADMIN_SLUG,
  type PermissionAction,
  type PermissionRef,
  type PermissionResource,
} from './permissions'

/**
 * Database-backed RBAC.
 *
 * Each user has one `role` (a `Roles` document) whose `permissions` matrix is edited by
 * admins in `/admin`. Access rules ask `hasPermission(req, resource, action)` instead of
 * checking hardcoded role names. Default matrices live in `./permissions.ts`.
 *
 * `req.user.role` is normally populated (Users `auth.depth`), so checks need no queries. When
 * it is only an ID (GraphQL, or a JWT-only user object) the role is fetched once per request.
 * A role with slug `super_admin` always has every permission, as a lockout fail-safe.
 */

/** Anything carrying the acting user and a Payload instance (a full request or a minimal one). */
export type PermissionRequest =
  | PayloadRequest
  | { user: PayloadRequest['user'] | undefined; payload: Payload }

type RequestUser = PayloadRequest['user'] | undefined

/** A signed-in staff account (a `users` doc with a role assigned). */
export const isStaffUser = (user: RequestUser): boolean =>
  Boolean(user && user.collection === 'users' && user.role != null)

/** Role lookups by ID, cached per request object so a request fetches each role at most once. */
const roleCache = new WeakMap<object, Map<Role['id'], Promise<Role | null>>>()

/** The acting user's role document, or `null` (no user, no role, or a deleted role). */
export async function resolveRole(req: PermissionRequest): Promise<Role | null> {
  const { user } = req
  if (!user || user.collection !== 'users' || user.role == null) return null
  if (typeof user.role === 'object') return user.role

  const id = user.role
  let byId = roleCache.get(req)
  if (!byId) {
    byId = new Map()
    roleCache.set(req, byId)
  }
  let pending = byId.get(id)
  if (!pending) {
    pending = req.payload.findByID({
      collection: 'roles',
      id,
      depth: 0,
      overrideAccess: true,
      disableErrors: true,
      // Share the request's transaction when we have a full request.
      ...('context' in req ? { req } : {}),
    })
    byId.set(id, pending)
  }
  return pending
}

export const isSuperAdminRole = (role: Pick<Role, 'slug'> | null | undefined): boolean =>
  role?.slug === SUPER_ADMIN_SLUG

/** Reads one checkbox from a role's matrix (unset counts as `false`). */
export function roleHasPermission<R extends PermissionResource>(
  role: Pick<Role, 'slug' | 'permissions'> | null | undefined,
  resource: R,
  action: PermissionAction<R>,
): boolean {
  if (!role) return false
  if (isSuperAdminRole(role)) return true
  const group = role.permissions?.[resource] as Record<string, boolean | null | undefined> | undefined
  return group?.[action] === true
}

/** Does the acting user's role grant `resource.action`? */
export async function hasPermission<R extends PermissionResource>(
  req: PermissionRequest,
  resource: R,
  action: PermissionAction<R>,
): Promise<boolean> {
  return roleHasPermission(await resolveRole(req), resource, action)
}

/** True if the acting user's role grants ANY of `refs`. */
export async function hasAnyPermission(
  req: PermissionRequest,
  ...refs: PermissionRef[]
): Promise<boolean> {
  const role = await resolveRole(req)
  return refs.some(([resource, action]) =>
    roleHasPermission(role, resource, action as PermissionAction<typeof resource>),
  )
}

/** Is the acting user a Super Admin (by role slug)? */
export async function isSuperAdminRequest(req: PermissionRequest): Promise<boolean> {
  return isSuperAdminRole(await resolveRole(req))
}

/* ---------- Access factories (usable as collection `Access` or field `FieldAccess`) ---------- */

type AccessFn = (args: { req: PayloadRequest }) => Promise<boolean>

/** Grants access if the user's role has ANY of the given permissions. */
export const can =
  (...refs: PermissionRef[]): AccessFn =>
  ({ req }) =>
    hasAnyPermission(req, ...refs)

/** Spread into a field's `access`: writable on create/update with the given permissions. */
export const writableWith = (
  create: PermissionRef,
  update: PermissionRef = create,
): { create: FieldAccess; update: FieldAccess } => ({
  create: can(create),
  update: can(update),
})

export const anyone: Access = () => true

/** Any signed-in staff member with a role (regardless of its permissions). */
export const isAuthenticated: Access = ({ req: { user } }) => isStaffUser(user)

/** Super Admin role only (for actions outside the permissions matrix, e.g. media deletes). */
export const isSuperAdmin: Access = ({ req }) => isSuperAdminRequest(req)
