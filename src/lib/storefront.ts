/**
 * Pure storefront helpers (client-safe): event dates, cart estimates and stock status.
 * Uses the same pricing math as the server (`src/services/pricing.ts`), so the cart estimate
 * matches the quote the Bookings hooks will price.
 */
import { addDays, toDay } from '@/lib/dates'
import { lineTotal, rentalDays, roundMoney } from '@/services/pricing'

export type LineType = 'item' | 'bundle'

export type CartLine = {
  lineType: LineType
  id: number
  name: string
  /** Daily rate shown when the line was added (display only; the server re-prices). */
  dailyRate: number
  quantity: number
}

export const cartKey = (lineType: LineType, id: number): string => `${lineType}-${id}`

/** Next Saturday–Sunday strictly after `today` (so the start is always tomorrow or later). */
export function defaultEventDates(today: string = toDay(new Date())): {
  startDate: string
  endDate: string
} {
  const weekday = new Date(`${today}T12:00:00.000Z`).getUTCDay() // 0 = Sunday … 6 = Saturday
  const untilSaturday = (6 - weekday + 7) % 7 || 7
  const startDate = addDays(today, untilSaturday)
  return { startDate, endDate: addDays(startDate, 1) }
}

/**
 * The window stock is checked over: one transit day before and one cleaning day after the
 * event (CLAUDE.md Rule 2), matching what a quote request checks.
 */
export const bufferedRange = (startDate: string, endDate: string) => ({
  startDate: addDays(startDate, -1),
  endDate: addDays(endDate, 1),
})

export type CartEstimate = {
  rentalDays: number
  lines: (CartLine & { lineTotal: number })[]
  total: number
}

/** Rate × quantity × rental days per line, plus the estimated total. */
export function estimateCart(lines: CartLine[], startDate: string, endDate: string): CartEstimate {
  const days = endDate >= startDate ? rentalDays(startDate, endDate) : 1
  const priced = lines.map((line) => ({
    ...line,
    lineTotal: lineTotal(line.quantity, line.dailyRate, days),
  }))
  return {
    rentalDays: days,
    lines: priced,
    total: roundMoney(priced.reduce((sum, line) => sum + line.lineTotal, 0)),
  }
}

/** At or below this many units left, a card shows "Low Stock". */
export const LOW_STOCK_THRESHOLD = 5

export type StockStatus = 'available' | 'low' | 'booked'

export const stockStatus = (available: number): StockStatus =>
  available <= 0 ? 'booked' : available <= LOW_STOCK_THRESHOLD ? 'low' : 'available'
