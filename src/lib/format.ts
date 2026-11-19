/** Display formatting shared by admin components (server and client). */

/** Money is shown in pounds sterling, UK formatting. */
export const CURRENCY = 'GBP'
const LOCALE = 'en-GB'

const money = new Intl.NumberFormat(LOCALE, { style: 'currency', currency: CURRENCY })
const compactMoney = new Intl.NumberFormat(LOCALE, {
  style: 'currency',
  currency: CURRENCY,
  notation: 'compact',
  maximumFractionDigits: 1,
})

/** `1234.5` → `£1,234.50`. */
export const formatMoney = (value: number): string => money.format(value)
/** `12500` → `£12.5K` (chart axes). */
export const formatCompactMoney = (value: number): string => compactMoney.format(value)

/** `2026-12-20` → `Sun 20 Dec` (UTC calendar day, no timezone drift). */
export const formatDay = (day: string): string =>
  new Date(`${day}T12:00:00.000Z`).toLocaleDateString(LOCALE, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  })
