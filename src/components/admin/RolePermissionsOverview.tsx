import type { BeforeListTableServerProps } from 'payload'
import React from 'react'

import { buildPermissionsOverview } from '@/services/roles'
import './role-permissions-overview.scss'

const base = 'role-permissions-overview'

/**
 * Read-only comparison of every role's permissions, rendered above the table on the Roles
 * list page. Reads roles with the viewer's own access (`overrideAccess: false`), so it shows
 * nothing a user couldn't already see in the list.
 */
export async function RolePermissionsOverview({ payload, user }: BeforeListTableServerProps) {
  if (!user) return null
  const { docs } = await payload.find({
    collection: 'roles',
    depth: 0,
    pagination: false,
    sort: 'id',
    user,
    overrideAccess: false,
  })
  if (docs.length === 0) return null

  const { roles, sections } = buildPermissionsOverview(docs)
  const rolesUrl = `${payload.config.routes.admin}/collections/roles`

  return (
    <details className={base} open>
      <summary className={`${base}__summary`}>Permissions matrix (compare roles at a glance)</summary>
      <div className={`${base}__scroll`}>
        <table className={`${base}__table`}>
          <thead>
            <tr>
              <th scope="col">Permission</th>
              {roles.map((role) => (
                <th key={role.id} scope="col">
                  <a href={`${rolesUrl}/${role.id}`}>{role.name}</a>
                  {role.isSystemRole && <span className={`${base}__tag`}>System</span>}
                </th>
              ))}
            </tr>
          </thead>
          {sections.map((section) => (
            <tbody key={section.resource}>
              <tr className={`${base}__section`}>
                <th scope="colgroup" colSpan={roles.length + 1}>
                  {section.label}
                </th>
              </tr>
              {section.rows.map((row) => (
                <tr key={row.action}>
                  <th scope="row">{row.label}</th>
                  {row.granted.map((granted, i) => (
                    <td
                      key={roles[i]?.id ?? i}
                      className={granted ? `${base}__yes` : `${base}__no`}
                      aria-label={granted ? 'Granted' : 'Not granted'}
                    >
                      {granted ? '✓' : '–'}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ))}
        </table>
      </div>
    </details>
  )
}
