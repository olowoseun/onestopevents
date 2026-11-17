/**
 * Booking pricing (CLAUDE.md Core Domain Rule 3: prices are snapshotted per line and never
 * re-read from the catalog for existing lines).
 */
import { daysInRange } from '@/lib/dates'

/** Rounds to 2 decimal places (currency minor units). */
export const roundMoney = (value: number): number =>
  Math.round((value + Number.EPSILON) * 100) / 100

/** Inclusive event days, minimum 1: a same-day event is 1 rental day. */
export const rentalDays = (eventStartDate: string, eventEndDate: string): number =>
  Math.max(1, daysInRange(eventStartDate, eventEndDate))

export const lineTotal = (quantity: number, unitPriceSnapshot: number, days: number): number =>
  roundMoney(quantity * unitPriceSnapshot * days)

export const bookingTotals = (
  lineTotals: number[],
  securityDeposit: number,
): { subtotal: number; totalAmount: number } => {
  const subtotal = roundMoney(lineTotals.reduce((sum, t) => sum + t, 0))
  return { subtotal, totalAmount: roundMoney(subtotal + securityDeposit) }
}
