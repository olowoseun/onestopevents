'use client'

import React from 'react'
import { CircleCheck, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet'
import { formatDay, formatMoney } from '@/lib/format'
import { cartKey, estimateCart, type CartLine } from '@/lib/storefront'
import type { QuoteSuccess } from '@/services/quotes'
import { QuantityStepper } from './QuantityStepper'
import { QuoteForm } from './QuoteForm'

export type SubmittedQuote = QuoteSuccess & {
  startDate: string
  endDate: string
  lines: CartLine[]
}

/** Slide-over cart: lines, dates, estimate, customer form; then the confirmation. */
export function QuoteCartSheet({
  open,
  onOpenChange,
  lines,
  startDate,
  endDate,
  datesValid,
  availableFor,
  onQuantityChange,
  onRemove,
  submitted,
  onSubmitted,
  onShortfall,
  onStartNew,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  lines: CartLine[]
  startDate: string
  endDate: string
  datesValid: boolean
  /** Units available for the dates, or null while loading. */
  availableFor: (line: CartLine) => number | null
  onQuantityChange: (line: CartLine, quantity: number) => void
  onRemove: (line: CartLine) => void
  submitted: SubmittedQuote | null
  onSubmitted: (result: QuoteSuccess) => void
  onShortfall: () => void
  onStartNew: () => void
}) {
  const estimate = estimateCart(lines, startDate, endDate)
  const overStock = lines.some((l) => {
    const available = availableFor(l)
    return available !== null && l.quantity > available
  })

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="gap-0 overflow-y-auto">
        {submitted ? (
          <Confirmation quote={submitted} onStartNew={onStartNew} />
        ) : (
          <>
            <SheetHeader className="border-b">
              <SheetTitle>Your quote</SheetTitle>
              <SheetDescription>
                {formatDay(startDate)} – {formatDay(endDate)} · {estimate.rentalDays} rental{' '}
                {estimate.rentalDays === 1 ? 'day' : 'days'}
              </SheetDescription>
            </SheetHeader>

            {lines.length === 0 ? (
              <p className="p-4 text-sm text-muted-foreground">
                Your quote is empty. Add equipment or packages to get started.
              </p>
            ) : (
              <div className="grid gap-5 p-4">
                <ul className="grid gap-4">
                  {estimate.lines.map((line) => {
                    const available = availableFor(line)
                    const tooMany = available !== null && line.quantity > available
                    return (
                      <li key={cartKey(line.lineType, line.id)} className="grid gap-2">
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <p className="font-medium">{line.name}</p>
                            <p className="text-xs text-muted-foreground">
                              {formatMoney(line.dailyRate)} × {line.quantity} ×{' '}
                              {estimate.rentalDays} {estimate.rentalDays === 1 ? 'day' : 'days'}
                            </p>
                          </div>
                          <p className="font-medium tabular-nums">{formatMoney(line.lineTotal)}</p>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <QuantityStepper
                            value={line.quantity}
                            onChange={(q) => onQuantityChange(line, q)}
                            max={Math.max(line.quantity, available ?? line.quantity)}
                            label={`Quantity of ${line.name}`}
                          />
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onRemove(line)}
                            aria-label={`Remove ${line.name}`}
                          >
                            <Trash2 />
                            Remove
                          </Button>
                        </div>
                        {tooMany && (
                          <p className="text-xs text-destructive">
                            Only {available} available for these dates.
                          </p>
                        )}
                      </li>
                    )
                  })}
                </ul>

                <div className="flex items-baseline justify-between border-t pt-4">
                  <span className="font-semibold">Estimated total</span>
                  <span className="text-xl font-semibold tabular-nums">
                    {formatMoney(estimate.total)}
                  </span>
                </div>
                <p className="-mt-3 text-xs text-muted-foreground">
                  Excludes any refundable security deposit, delivery and VAT.
                </p>

                <QuoteForm
                  lines={lines}
                  startDate={startDate}
                  endDate={endDate}
                  disabled={!datesValid || overStock}
                  onSubmitted={onSubmitted}
                  onShortfall={onShortfall}
                />
              </div>
            )}
          </>
        )}
      </SheetContent>
    </Sheet>
  )
}

function Confirmation({ quote, onStartNew }: { quote: SubmittedQuote; onStartNew: () => void }) {
  return (
    <div className="grid gap-5 p-6">
      <div className="grid justify-items-center gap-2 text-center">
        <CircleCheck className="size-12 text-brand" aria-hidden />
        <SheetTitle className="text-xl">Quote request received</SheetTitle>
        <SheetDescription>
          We&apos;ll check everything and get back to you shortly.
        </SheetDescription>
      </div>
      <div className="grid gap-3 rounded-lg border p-4 text-sm">
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">Reference</span>
          <span className="font-mono font-semibold" data-testid="booking-number">
            {quote.bookingNumber}
          </span>
        </div>
        <div className="flex justify-between gap-4">
          <span className="text-muted-foreground">Dates</span>
          <span>
            {formatDay(quote.startDate)} – {formatDay(quote.endDate)} ({quote.rentalDays}{' '}
            {quote.rentalDays === 1 ? 'day' : 'days'})
          </span>
        </div>
        <ul className="grid gap-1 border-t pt-3">
          {quote.lines.map((l) => (
            <li key={cartKey(l.lineType, l.id)} className="flex justify-between gap-4">
              <span>{l.name}</span>
              <span className="tabular-nums">× {l.quantity}</span>
            </li>
          ))}
        </ul>
        <div className="flex justify-between gap-4 border-t pt-3 font-semibold">
          <span>Estimated total</span>
          <span className="tabular-nums">{formatMoney(quote.totalAmount)}</span>
        </div>
      </div>
      <Button variant="brand" onClick={onStartNew}>
        Start New Quote
      </Button>
    </div>
  )
}
