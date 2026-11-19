'use client'

import React from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type TooltipContentProps,
} from 'recharts'

import { formatCompactMoney, formatMoney } from '@/lib/format'
import type { RentalDashboardData } from '@/services/analytics'

type Datum = RentalDashboardData['utilization'][number]

const base = 'rental-dashboard'

/**
 * Utilization % per category, plus projected revenue on a second axis when the viewer may
 * see money. Colors come from Payload's theme variables via class names (see the SCSS), so
 * the chart follows the admin's light/dark theme.
 */
export function UtilizationChart({ data, showRevenue }: { data: Datum[]; showRevenue: boolean }) {
  return (
    <div className={`${base}__chart`}>
      <ResponsiveContainer width="100%" height={280}>
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barGap={4}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="categoryName" tickLine={false} interval={0} />
          <YAxis
            yAxisId="pct"
            domain={[0, (max: number) => Math.max(100, Math.ceil(max))]}
            tickFormatter={(v: number) => `${v}%`}
            tickLine={false}
            axisLine={false}
            width={48}
          />
          {showRevenue && (
            <YAxis
              yAxisId="revenue"
              orientation="right"
              tickFormatter={(v: number) => formatCompactMoney(v)}
              tickLine={false}
              axisLine={false}
              width={64}
            />
          )}
          <Tooltip content={ChartTooltip} cursor={{ className: `${base}__chart-cursor` }} />
          <Legend
            formatter={(value: string) => <span className={`${base}__legend-text`}>{value}</span>}
          />
          <Bar
            yAxisId="pct"
            dataKey="utilizationPercentage"
            name="Utilization"
            className={`${base}__bar--utilization`}
            radius={[3, 3, 0, 0]}
            maxBarSize={40}
          />
          {showRevenue && (
            <Bar
              yAxisId="revenue"
              dataKey="projectedRevenue"
              name="Projected revenue"
              className={`${base}__bar--revenue`}
              radius={[3, 3, 0, 0]}
              maxBarSize={40}
            />
          )}
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
}

function ChartTooltip({ active, payload }: TooltipContentProps<number, string>) {
  const datum = payload?.[0]?.payload as Datum | undefined
  if (!active || !datum) return null
  return (
    <div className={`${base}__tooltip`}>
      <strong>{datum.categoryName}</strong>
      <div>
        <span className={`${base}__swatch ${base}__swatch--utilization`} />
        Utilization: {datum.utilizationPercentage}%
      </div>
      <div className={`${base}__muted`}>
        {datum.bookedUnitDays.toLocaleString('en-GB')} of{' '}
        {datum.totalCapacityUnitDays.toLocaleString('en-GB')} unit-days booked
      </div>
      {datum.projectedRevenue !== null && (
        <div>
          <span className={`${base}__swatch ${base}__swatch--revenue`} />
          Projected revenue: {formatMoney(datum.projectedRevenue)}
        </div>
      )}
    </div>
  )
}
