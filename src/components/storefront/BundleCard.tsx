'use client'

import React from 'react'

import { Badge } from '@/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import { formatMoney } from '@/lib/format'
import type { CatalogBundle } from '@/services/catalog'
import { AddToQuote } from './AddToQuote'
import { AvailabilityBadge } from './AvailabilityBadge'
import { CatalogImage } from './CatalogImage'

export function BundleCard({
  bundle,
  available,
  inCart,
  onAdd,
}: {
  bundle: CatalogBundle
  available: number | null
  inCart: number
  onAdd: (quantity: number) => void
}) {
  const includes = bundle.contents.map((c) => `${c.quantity}x ${c.name}`).join(', ')
  return (
    <Card className="gap-3 overflow-hidden pt-0">
      <CatalogImage image={bundle.image} name={bundle.name} />
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge>Package</Badge>
          <span className="font-mono text-xs text-muted-foreground">{bundle.sku}</span>
        </div>
        <CardTitle>{bundle.name}</CardTitle>
        {includes && <CardDescription>Includes: {includes}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          <span className="text-lg font-semibold">{formatMoney(bundle.bundleDailyRate)}</span>
          <span className="text-muted-foreground"> / set / day</span>
        </p>
        <AvailabilityBadge available={available} unit="Sets Available" />
      </CardContent>
      <CardFooter className="mt-auto">
        <AddToQuote
          name={bundle.name}
          remaining={available === null ? null : available - inCart}
          onAdd={onAdd}
        />
      </CardFooter>
    </Card>
  )
}
