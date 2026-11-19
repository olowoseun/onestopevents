'use client'

import React, { useState, useTransition } from 'react'
import { CircleAlert, LoaderCircle } from 'lucide-react'

import { submitCustomerQuote } from '@/actions/quotes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import type { CartLine } from '@/lib/storefront'
import type { QuoteFailure, QuoteSuccess } from '@/services/quotes'

type Fields = {
  fullName: string
  companyName: string
  email: string
  phone: string
  deliveryAddress: string
  notes: string
}

const EMPTY: Fields = {
  fullName: '',
  companyName: '',
  email: '',
  phone: '',
  deliveryAddress: '',
  notes: '',
}

/** Customer details → `submitCustomerQuote`. Shows field errors and stock shortfalls inline. */
export function QuoteForm({
  lines,
  startDate,
  endDate,
  disabled,
  onSubmitted,
  onShortfall,
}: {
  lines: CartLine[]
  startDate: string
  endDate: string
  disabled: boolean
  onSubmitted: (result: QuoteSuccess) => void
  /** Called when stock ran out, so the page can refresh availability. */
  onShortfall: () => void
}) {
  const [fields, setFields] = useState<Fields>(EMPTY)
  const [failure, setFailure] = useState<QuoteFailure | null>(null)
  const [pending, startTransition] = useTransition()

  const set =
    (key: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setFields((f) => ({ ...f, [key]: e.target.value }))
  const errorFor = (key: string) => failure?.fieldErrors?.[key]?.[0]

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const website = String(new FormData(e.currentTarget).get('website') ?? '')
    startTransition(async () => {
      const result = await submitCustomerQuote({
        ...fields,
        website,
        eventStartDate: startDate,
        eventEndDate: endDate,
        lines: lines.map((l) => ({ lineType: l.lineType, id: String(l.id), quantity: l.quantity })),
      })
      if (result.success) {
        setFailure(null)
        setFields(EMPTY)
        onSubmitted(result)
      } else {
        setFailure(result)
        if (result.shortfalls?.length) onShortfall()
      }
    })
  }

  const field = (key: keyof Fields, label: string, props: React.ComponentProps<'input'> = {}) => (
    <div className="grid gap-1.5">
      <Label htmlFor={`quote-${key}`}>{label}</Label>
      <Input
        id={`quote-${key}`}
        value={fields[key]}
        onChange={set(key)}
        aria-invalid={errorFor(key) ? true : undefined}
        aria-describedby={errorFor(key) ? `quote-${key}-error` : undefined}
        {...props}
      />
      {errorFor(key) && (
        <p id={`quote-${key}-error`} className="text-xs text-destructive">
          {errorFor(key)}
        </p>
      )}
    </div>
  )

  return (
    <form onSubmit={submit} className="grid gap-3" noValidate>
      <h3 className="font-semibold">Your details</h3>
      {field('fullName', 'Full name', { required: true, autoComplete: 'name' })}
      {field('companyName', 'Company (optional)', { autoComplete: 'organization' })}
      <div className="grid gap-3 sm:grid-cols-2">
        {field('email', 'Email', { type: 'email', required: true, autoComplete: 'email' })}
        {field('phone', 'Phone', { type: 'tel', required: true, autoComplete: 'tel' })}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="quote-deliveryAddress">Venue / delivery address</Label>
        <Textarea
          id="quote-deliveryAddress"
          value={fields.deliveryAddress}
          onChange={set('deliveryAddress')}
          required
          autoComplete="street-address"
          aria-invalid={errorFor('deliveryAddress') ? true : undefined}
        />
        {errorFor('deliveryAddress') && (
          <p className="text-xs text-destructive">{errorFor('deliveryAddress')}</p>
        )}
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="quote-notes">Event notes</Label>
        <Textarea
          id="quote-notes"
          value={fields.notes}
          onChange={set('notes')}
          placeholder="Set-up times, access, anything we should know"
        />
      </div>

      {/* Honeypot: hidden from people and assistive tech; bots tend to fill it in. */}
      <div aria-hidden className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor="quote-website">Website</label>
        <input id="quote-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
      </div>

      {failure && (
        <div
          role="alert"
          className="grid gap-1 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
        >
          <p className="flex items-center gap-2 font-medium text-destructive">
            <CircleAlert className="size-4" aria-hidden />
            {failure.error}
          </p>
          {failure.shortfalls?.map((s) => (
            <p key={s.itemId} className="text-muted-foreground">
              {s.name}: you asked for {s.requested}, {s.available} available for these dates.
            </p>
          ))}
          {(failure.fieldErrors?.eventStartDate || failure.fieldErrors?.eventEndDate) && (
            <p className="text-muted-foreground">
              {failure.fieldErrors.eventStartDate?.[0] ?? failure.fieldErrors.eventEndDate?.[0]}
            </p>
          )}
          {failure.fieldErrors?.lines && (
            <p className="text-muted-foreground">{failure.fieldErrors.lines[0]}</p>
          )}
        </div>
      )}

      <Button type="submit" variant="brand" size="lg" disabled={disabled || pending}>
        {pending && <LoaderCircle className="animate-spin" aria-hidden />}
        {pending ? 'Sending…' : 'Request Quote'}
      </Button>
      <p className="text-xs text-muted-foreground">
        No payment now. We&apos;ll confirm availability and send your final quote.
      </p>
    </form>
  )
}
