/**
 * Booking pricing (CLAUDE.md Core Domain Rule 3: prices are snapshotted per line and never
 * re-read from the catalog for existing lines).
 */
import { daysInRange } from '@/lib/dates'

/**
 * Rounds to 2 decimal places (currency minor units), half away from zero, at any magnitude.
 *
 * `value * 100` carries binary error (10.005 * 100 = 1000.4999999999999), so it's first
 * snapped to 15 significant digits, the precision a double can represent exactly, which
 * restores the intended decimal (1000.5) before rounding. (The old `+ Number.EPSILON` nudge
 * only worked for values below 2.)
 */
export const roundMoney = (value: number): number => {
  if (!Number.isFinite(value)) return value
  const cents = Math.round(Number((Math.abs(value) * 100).toPrecision(15)))
  return (Math.sign(value) * cents) / 100 || 0 // `|| 0` turns -0 into 0
}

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
