import React from 'react'

import { Badge } from '@/components/ui/badge'
import { stockStatus } from '@/lib/storefront'

/** Live stock for the chosen dates; `null` while availability is loading. */
export function AvailabilityBadge({
  available,
  unit = 'Available',
}: {
  available: number | null
  /** e.g. "Sets Available" for bundles. */
  unit?: string
}) {
  if (available === null) return <Badge variant="muted">Checking dates…</Badge>
  const status = stockStatus(available)
  if (status === 'booked') return <Badge variant="muted">Booked for Dates</Badge>
  if (status === 'low') return <Badge variant="warning">Low Stock ({available} left)</Badge>
  return (
    <Badge variant="success">
      {available.toLocaleString('en-GB')} {unit}
    </Badge>
  )
}
