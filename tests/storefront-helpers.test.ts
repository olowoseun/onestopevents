/** Storefront helpers: default dates, buffer window, cart estimate and stock status. */
import { describe, expect, it } from 'vitest'

import {
  bufferedRange,
  defaultEventDates,
  estimateCart,
  LOW_STOCK_THRESHOLD,
  stockStatus,
} from '@/lib/storefront'

describe('defaultEventDates', () => {
  it.each([
    ['2026-11-18', '2026-11-21'], // Wednesday → that Saturday
    ['2026-11-20', '2026-11-21'], // Friday → tomorrow
    ['2026-11-21', '2026-11-28'], // Saturday → next week (start must be after today)
    ['2026-11-22', '2026-11-28'], // Sunday → next Saturday
  ])('from %s starts on %s and lasts the weekend', (today, saturday) => {
    const { startDate, endDate } = defaultEventDates(today)
    expect(startDate).toBe(saturday)
    expect(new Date(`${startDate}T12:00:00Z`).getUTCDay()).toBe(6)
    expect(endDate).toBe(`2026-11-${Number(saturday.slice(8)) + 1}`)
  })
})

describe('bufferedRange', () => {
  it('adds one day each side, across month boundaries', () => {
    expect(bufferedRange('2026-12-01', '2026-12-31')).toEqual({
      startDate: '2026-11-30',
      endDate: '2027-01-01',
    })
  })
})

describe('estimateCart', () => {
  it('prices rate × quantity × inclusive days with money rounding', () => {
    const estimate = estimateCart(
      [
        { lineType: 'item', id: 1, name: 'Chair', dailyRate: 2.5, quantity: 50 },
        { lineType: 'bundle', id: 2, name: 'Set', dailyRate: 0.335, quantity: 3 },
      ],
      '2026-12-20',
      '2026-12-22',
    )
    expect(estimate.rentalDays).toBe(3)
    expect(estimate.lines.map((l) => l.lineTotal)).toEqual([375, 3.02])
    expect(estimate.total).toBe(378.02)
  })

  it('counts a same-day event as one day and handles an empty cart', () => {
    expect(estimateCart([], '2026-12-20', '2026-12-20')).toEqual({
      rentalDays: 1,
      lines: [],
      total: 0,
    })
  })
})

describe('stockStatus', () => {
  it('maps availability to the badge states', () => {
    expect(stockStatus(0)).toBe('booked')
    expect(stockStatus(-2)).toBe('booked')
    expect(stockStatus(1)).toBe('low')
    expect(stockStatus(LOW_STOCK_THRESHOLD)).toBe('low')
    expect(stockStatus(LOW_STOCK_THRESHOLD + 1)).toBe('available')
  })
})
