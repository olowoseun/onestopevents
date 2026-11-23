import type { ServerProps } from 'payload'
import Link from 'next/link'
import React from 'react'

import { formatDay, formatMoney } from '@/lib/format'
import { getRentalDashboardData, type LogisticsEventType } from '@/services/analytics'
import { UtilizationChart } from './UtilizationChart'
import './rental-dashboard.scss'

const base = 'rental-dashboard'

const EVENT_LABELS: Record<LogisticsEventType, string> = {
  OVERDUE_PICKUP: 'Overdue pickup',
  DISPATCH: 'Dispatch',
  PICKUP: 'Pickup',
}

const MASKED = '••••'

/**
 * Rental analytics & logistics, rendered above Payload's collection cards on `/admin`.
 * RBAC lives in `getRentalDashboardData`: nothing renders without the role permission
 * `analytics.canViewDashboard`, and money figures only reach the page with
 * `analytics.canViewRevenue`.
 */
export async function RentalDashboard({ payload, user }: ServerProps) {
  const data = await getRentalDashboardData(user, { payload })
  if (!data) return null

  const adminRoute = payload.config.routes.admin
  const collectionUrl = (slug: string, suffix = '') =>
    `${adminRoute}/collections/${slug}${suffix}`
  const { kpis, canViewRevenue } = data

  return (
    <section className={base} aria-label="Rental analytics">
      <div className={`${base}__kpis`}>
        <Kpi
          label="Month-to-Date Revenue"
          value={kpis.mtdRevenue === null ? MASKED : formatMoney(kpis.mtdRevenue)}
          hint={
            kpis.mtdRevenue === null
              ? 'Hidden for your role'
              : `Events starting ${formatDay(kpis.month.start)} – ${formatDay(kpis.month.end)}, excl. deposits`
          }
        />
        <Kpi
          label="Active Rentals Out on Site"
          value={String(kpis.activeRentalsCount)}
          hint="Bookings currently dispatched"
        />
        <Kpi
          label="Pending Quotes"
          value={String(kpis.pendingQuotes.count)}
          hint={
            kpis.pendingQuotes.totalValue === null
              ? 'Upcoming quotes awaiting confirmation'
              : `${formatMoney(kpis.pendingQuotes.totalValue)} pipeline value`
          }
        />
        <Kpi
          label="Items in Maintenance"
          value={String(kpis.maintenanceAlertsCount)}
          hint="Unresolved maintenance records →"
          href={collectionUrl('item-maintenance')}
          tone={kpis.maintenanceAlertsCount > 0 ? 'warning' : undefined}
        />
      </div>

      <div className={`${base}__row`}>
        <div className={`${base}__card ${base}__card--grow`}>
          <header className={`${base}__card-header`}>
            <h3>Category Utilization</h3>
            <span className={`${base}__muted`}>Next {data.utilizationDays} days</span>
          </header>
          {data.utilization.length === 0 ? (
            <p className={`${base}__muted`}>No categories yet.</p>
          ) : (
            <UtilizationChart data={data.utilization} showRevenue={canViewRevenue} />
          )}
        </div>

        <div className={`${base}__card ${base}__actions`}>
          <header className={`${base}__card-header`}>
            <h3>Quick Actions</h3>
          </header>
          <Link className={`${base}__action`} href={collectionUrl('bookings', '/create')}>
            + New Quote
          </Link>
          <Link className={`${base}__action`} href={collectionUrl('item-maintenance', '/create')}>
            + Log Maintenance
          </Link>
          <Link className={`${base}__action`} href={collectionUrl('items')}>
            Inventory Catalog
          </Link>
        </div>
      </div>

      <div className={`${base}__card`}>
        <header className={`${base}__card-header`}>
          <h3>Dispatch &amp; Pickup Schedule</h3>
          <span className={`${base}__muted`}>Next {data.logisticsDays} days</span>
        </header>
        {data.logistics.length === 0 ? (
          <p className={`${base}__muted`}>No deliveries or pickups scheduled.</p>
        ) : (
          <div className={`${base}__table-wrap`}>
            <table className={`${base}__table`}>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Type</th>
                  <th>Booking</th>
                  <th>Customer</th>
                  <th>Delivery address</th>
                  <th>Equipment</th>
                </tr>
              </thead>
              <tbody>
                {data.logistics.map((event) => (
                  <tr
                    key={event.id}
                    className={event.type === 'OVERDUE_PICKUP' ? `${base}__row--overdue` : undefined}
                  >
                    <td className={`${base}__nowrap`}>{formatDay(event.date)}</td>
                    <td>
                      <span className={`${base}__badge ${base}__badge--${event.type.toLowerCase()}`}>
                        {EVENT_LABELS[event.type]}
                      </span>
                    </td>
                    <td className={`${base}__nowrap`}>
                      <Link href={collectionUrl('bookings', `/${event.bookingId}`)}>
                        {event.bookingNumber || `#${event.bookingId}`}
                      </Link>
                    </td>
                    <td>
                      {event.customerName}
                      {event.companyName && (
                        <div className={`${base}__muted`}>{event.companyName}</div>
                      )}
                    </td>
                    <td className={`${base}__address`}>{event.deliveryAddress ?? '—'}</td>
                    <td>{event.itemSummary || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}

function Kpi(props: {
  label: string
  value: string
  hint: string
  href?: string
  tone?: 'warning'
}) {
  const className = `${base}__card ${base}__kpi${props.tone ? ` ${base}__kpi--${props.tone}` : ''}`
  const body = (
    <>
      <span className={`${base}__kpi-label`}>{props.label}</span>
      <span className={`${base}__kpi-value`}>{props.value}</span>
      <span className={`${base}__muted`}>{props.hint}</span>
    </>
  )
  return props.href ? (
    <Link className={`${className} ${base}__kpi--link`} href={props.href}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  )
}

export default RentalDashboard
