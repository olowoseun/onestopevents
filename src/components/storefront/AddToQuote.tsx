'use client'

import React, { useState } from 'react'

import { Button } from '@/components/ui/button'
import { QuantityStepper } from './QuantityStepper'

/**
 * Stepper + "Add to Quote". The cap is what's still available for the dates after what's
 * already in the cart, so customers can't add more than the stock shown.
 */
export function AddToQuote({
  name,
  remaining,
  onAdd,
}: {
  name: string
  /** Units still addable (available − already in cart); `null` while loading. */
  remaining: number | null
  onAdd: (quantity: number) => void
}) {
  const [quantity, setQuantity] = useState(1)
  const max = Math.max(1, remaining ?? 1)
  const disabled = remaining === null || remaining <= 0
  const value = Math.min(quantity, max)

  return (
    <div className="flex flex-wrap items-center gap-2">
      <QuantityStepper
        value={value}
        onChange={setQuantity}
        max={max}
        label={`Quantity of ${name}`}
        disabled={disabled}
      />
      <Button
        type="button"
        variant="brand"
        size="sm"
        className="flex-1"
        disabled={disabled}
        onClick={() => {
          onAdd(value)
          setQuantity(1)
        }}
      >
        {remaining !== null && remaining <= 0 ? 'Max in Quote' : 'Add to Quote'}
      </Button>
    </div>
  )
}
