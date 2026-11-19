'use client'

import React from 'react'
import { CalendarDays, ShoppingCart } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** Sticky brand bar with the event date pickers and the quote cart button. */
export function StoreHeader({
  startDate,
  endDate,
  minDate,
  onDatesChange,
  cartCount,
  onOpenCart,
  dateError,
  loading,
}: {
  startDate: string
  endDate: string
  minDate: string
  onDatesChange: (dates: { startDate: string; endDate: string }) => void
  cartCount: number
  onOpenCart: () => void
  dateError: string | null
  loading: boolean
}) {
  return (
    <header className="sticky top-0 z-40 border-b bg-background/90 backdrop-blur supports-[backdrop-filter]:bg-background/75">
      <div className="mx-auto flex max-w-7xl flex-col gap-3 px-4 py-3 md:flex-row md:items-end md:justify-between">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-xl font-bold tracking-tight">
              OneStop <span className="text-brand">Events</span>
            </p>
            <p className="text-xs text-muted-foreground">Event equipment hire</p>
          </div>
          <Button variant="outline" className="relative md:hidden" onClick={onOpenCart}>
            <ShoppingCart />
            <span className="sr-only">Open quote cart</span>
            <CartCount count={cartCount} />
          </Button>
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex items-end gap-2">
            <CalendarDays
              className="mb-2 hidden size-5 text-muted-foreground sm:block"
              aria-hidden
            />
            <div className="grid flex-1 gap-1">
              <Label htmlFor="event-start">Event start</Label>
              <Input
                id="event-start"
                type="date"
                value={startDate}
                min={minDate}
                aria-invalid={dateError ? true : undefined}
                onChange={(e) => {
                  const value = e.target.value
                  if (!value) return
                  onDatesChange({ startDate: value, endDate: endDate < value ? value : endDate })
                }}
              />
            </div>
            <div className="grid flex-1 gap-1">
              <Label htmlFor="event-end">Event end</Label>
              <Input
                id="event-end"
                type="date"
                value={endDate}
                min={startDate || minDate}
                aria-invalid={dateError ? true : undefined}
                onChange={(e) =>
                  e.target.value && onDatesChange({ startDate, endDate: e.target.value })
                }
              />
            </div>
          </div>
          <p className="min-h-4 text-xs text-muted-foreground" aria-live="polite">
            {dateError ? (
              <span className="text-destructive">{dateError}</span>
            ) : loading ? (
              'Checking availability…'
            ) : (
              'Stock shown for your dates, including a delivery day before and a collection day after.'
            )}
          </p>
        </div>

        <Button variant="outline" className="relative hidden md:inline-flex" onClick={onOpenCart}>
          <ShoppingCart />
          Quote Cart
          <CartCount count={cartCount} />
        </Button>
      </div>
    </header>
  )
}

function CartCount({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <span
      className="absolute -top-2 -right-2 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1 text-xs font-semibold text-brand-foreground"
      aria-label={`${count} in quote`}
    >
      {count > 99 ? '99+' : count}
    </span>
  )
}
