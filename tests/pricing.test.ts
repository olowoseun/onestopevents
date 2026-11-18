/**
 * Pricing math (CLAUDE.md Core Domain Rule 3): rounding, rental days and totals.
 * Pure functions, so no database fixtures are needed.
 */
import { describe, expect, it } from 'vitest'

import { bookingTotals, lineTotal, rentalDays, roundMoney } from '@/services/pricing'

describe('roundMoney', () => {
  it('rounds half-cents up consistently at every magnitude', () => {
    // 1.005 and 10.005 are both stored just below .005 in binary; the old EPSILON nudge
    // only fixed values below 2, so 10.005 rounded down.
    expect(roundMoney(1.005)).toBe(1.01)
    expect(roundMoney(10.005)).toBe(10.01)
    expect(roundMoney(1234.565)).toBe(1234.57)
    expect(roundMoney(1_000_000.005)).toBe(1_000_000.01)
  })

  it('rounds below half down and leaves exact values alone', () => {
    expect(roundMoney(10.004)).toBe(10)
    expect(roundMoney(10.0049999)).toBe(10)
    expect(roundMoney(19.99)).toBe(19.99)
    expect(roundMoney(0.1 + 0.2)).toBe(0.3)
  })

  it('handles zero and negatives symmetrically (half away from zero, never -0)', () => {
    expect(roundMoney(0)).toBe(0)
    expect(Object.is(roundMoney(-0.001), 0)).toBe(true)
    expect(roundMoney(-10.005)).toBe(-10.01)
    expect(roundMoney(-10.004)).toBe(-10)
  })

  it('passes non-finite values through', () => {
    expect(roundMoney(Number.NaN)).toBeNaN()
    expect(roundMoney(Number.POSITIVE_INFINITY)).toBe(Number.POSITIVE_INFINITY)
  })
})

describe('line and booking totals', () => {
  it('a same-day event is 1 rental day; ranges are inclusive', () => {
    expect(rentalDays('2026-12-20', '2026-12-20')).toBe(1)
    expect(rentalDays('2026-12-20', '2026-12-21')).toBe(2)
  })

  it('rounds line totals and booking totals to cents', () => {
    expect(lineTotal(3, 3.335, 1)).toBe(10.01) // 10.005
    expect(lineTotal(0, 5, 2)).toBe(0)
    expect(bookingTotals([10.01, 0.1, 0.2], 50)).toEqual({ subtotal: 10.31, totalAmount: 60.31 })
    expect(bookingTotals([], 0)).toEqual({ subtotal: 0, totalAmount: 0 })
  })
})
