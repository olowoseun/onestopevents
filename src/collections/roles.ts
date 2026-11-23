import { ValidationError, type CollectionConfig, type Field } from 'payload'

import {
  PERMISSION_DEFINITIONS,
  PERMISSION_RESOURCES,
} from '@/access/permissions'
import { can, isAuthenticated } from '@/access/roles'
import type { Role } from '@/payload-types'
import {
  assertNoAdminLockout,
  assertRoleDeletable,
  ROLE_SLUG_PATTERN,
  toRoleSlug,
} from '@/services/roles'

const canManageRoles = can(['adminSecurity', 'canManageRoles'])

/** Only trusted server code (seed, system-role sync) may write this field. */
const serverOnly = { create: () => false, update: () => false }

/**
 * `permissions.<resource>.<action>` checkboxes, generated from PERMISSION_DEFINITIONS.
 * Each resource is a collapsible section with its checkboxes laid out in one row.
 */
const permissionsField: Field = {
  name: 'permissions',
  type: 'group',
  label: 'Permissions',
  admin: {
    description:
      'Tick what staff with this role may do. Changes apply on their next request; no deploy needed. Super Admin always has full access.',
  },
  fields: PERMISSION_RESOURCES.map((resource): Field => {
    const definition: {
      label: string
      description?: string
      actions: Record<string, { label: string; description?: string }>
    } = PERMISSION_DEFINITIONS[resource]
    return {
      type: 'collapsible',
      label: definition.label,
      admin: { description: definition.description },
      fields: [
        {
          name: resource,
          type: 'group',
          label: false,
          fields: [
            {
              type: 'row',
              fields: Object.entries(definition.actions).map(
                ([action, { label, description }]): Field => ({
                  name: action,
                  type: 'checkbox',
                  label,
                  defaultValue: false,
                  admin: { description, width: '33%' },
                }),
              ),
            },
          ],
        },
      ],
    }
  }),
}

/**
 * Staff roles and their permission matrices, edited from `/admin` by users with
 * `adminSecurity.canManageRoles`. Built-in roles (`isSystemRole`) can't be deleted, and the
 * Super Admin role can never lose role/user management.
 */
export const Roles: CollectionConfig = {
  slug: 'roles',
  admin: {
    useAsTitle: 'name',
    defaultColumns: ['name', 'slug', 'description', 'isSystemRole'],
    group: 'Admin & Security',
    description: 'Define what each staff role can see and do.',
    components: {
      beforeListTable: ['/components/admin/RolePermissionsOverview#RolePermissionsOverview'],
    },
  },
  access: {
    read: isAuthenticated,
    create: canManageRoles,
    update: canManageRoles,
    delete: canManageRoles,
  },
  hooks: {
    beforeValidate: [
      ({ data, operation }) => {
        if (!data || operation !== 'create') return data
        // Derive the slug from the name when left blank; normalise whatever was typed.
        const source: unknown = typeof data.slug === 'string' && data.slug.trim() ? data.slug : data.name
        if (typeof source === 'string') data.slug = toRoleSlug(source)
        if (typeof data.slug === 'string' && !ROLE_SLUG_PATTERN.test(data.slug)) {
          throw new ValidationError({
            collection: 'roles',
            errors: [
              {
                path: 'slug',
                message: 'Use lowercase letters, numbers and underscores, starting with a letter.',
              },
            ],
          })
        }
        return data
      },
    ],
    beforeChange: [
      ({ data, operation, originalDoc }) => {
        const original = operation === 'update' ? (originalDoc as Role | undefined) : undefined
        // Slugs identify roles in code (e.g. the super_admin bypass): never change them, even
        // from trusted server code.
        if (original) data.slug = original.slug
        assertNoAdminLockout(data, original)
        return data
      },
    ],
    beforeDelete: [({ id, req }) => assertRoleDeletable(req, Number(id))],
  },
  fields: [
    { name: 'name', type: 'text', required: true, unique: true },
    {
      name: 'slug',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      // Writable on create only: shown read-only once the role exists.
      access: { update: () => false },
      admin: {
        position: 'sidebar',
        description:
          'Permanent identifier (e.g. junior_coordinator). Generated from the name if left blank; cannot be changed later.',
      },
    },
    {
      name: 'description',
      type: 'textarea',
      admin: { description: 'What staff members with this role do.' },
    },
    {
      name: 'isSystemRole',
      type: 'checkbox',
      defaultValue: false,
      access: serverOnly,
      admin: {
        position: 'sidebar',
        readOnly: true,
        description: 'Built-in roles cannot be deleted.',
      },
    },
    permissionsField,
    {
      name: 'users',
      type: 'join',
      collection: 'users',
      on: 'role',
      admin: { allowCreate: false, description: 'Staff currently assigned this role.' },
    },
  ],
}
