'use client'

import React from 'react'
import { Minus, Plus } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

/** Quantity input with − / + buttons, clamped to [min, max]. */
export function QuantityStepper({
  value,
  onChange,
  min = 1,
  max,
  label,
  disabled = false,
}: {
  value: number
  onChange: (value: number) => void
  min?: number
  max: number
  label: string
  disabled?: boolean
}) {
  const clamp = (n: number) =>
    Math.max(min, Math.min(max, Number.isFinite(n) ? Math.floor(n) : min))
  return (
    <div className="flex items-center" role="group" aria-label={label}>
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className="rounded-r-none"
        aria-label="Decrease quantity"
        disabled={disabled || value <= min}
        onClick={() => onChange(clamp(value - 1))}
      >
        <Minus />
      </Button>
      <Input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        value={value}
        disabled={disabled}
        aria-label={label}
        onChange={(e) => onChange(clamp(Number(e.target.value)))}
        className="h-8 w-16 [appearance:textfield] rounded-none border-x-0 text-center [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        className="rounded-l-none"
        aria-label="Increase quantity"
        disabled={disabled || value >= max}
        onClick={() => onChange(clamp(value + 1))}
      >
        <Plus />
      </Button>
    </div>
  )
}
