'use client'

import React from 'react'

import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card'
import { formatMoney } from '@/lib/format'
import type { CatalogItem } from '@/services/catalog'
import { AddToQuote } from './AddToQuote'
import { AvailabilityBadge } from './AvailabilityBadge'
import { CatalogImage } from './CatalogImage'

export function ItemCard({
  item,
  available,
  inCart,
  onAdd,
}: {
  item: CatalogItem
  available: number | null
  inCart: number
  onAdd: (quantity: number) => void
}) {
  return (
    <Card className="gap-3 overflow-hidden pt-0">
      <CatalogImage image={item.image} name={item.name} />
      <CardHeader className="gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {item.categoryName && <Badge variant="outline">{item.categoryName}</Badge>}
          <span className="font-mono text-xs text-muted-foreground">{item.sku}</span>
        </div>
        <CardTitle>{item.name}</CardTitle>
        {item.dimensions && <p className="text-sm text-muted-foreground">{item.dimensions}</p>}
      </CardHeader>
      <CardContent className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm">
          <span className="text-lg font-semibold">{formatMoney(item.dailyRate)}</span>
          <span className="text-muted-foreground"> / day</span>
        </p>
        <AvailabilityBadge available={available} />
      </CardContent>
      <CardFooter className="mt-auto">
        <AddToQuote
          name={item.name}
          remaining={available === null ? null : available - inCart}
          onAdd={onAdd}
        />
      </CardFooter>
    </Card>
  )
}
