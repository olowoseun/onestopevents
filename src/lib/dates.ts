/**
 * Day-granularity date helpers.
 *
 * Payload's `dayOnly` date picker stores the chosen calendar day as 12:00 UTC, so the UTC
 * calendar date of a stored value is always the day the user picked. Everything here works
 * in UTC calendar days (`YYYY-MM-DD`) to stay consistent with that.
 */

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** Normalizes a `YYYY-MM-DD` string, ISO timestamp or Date to its UTC calendar day `YYYY-MM-DD`. */
export const toDay = (input: string | Date): string => {
  if (typeof input === 'string' && DAY_RE.test(input)) {
    const parsed = new Date(`${input}T00:00:00.000Z`)
    // Reject impossible days like 2026-02-30 (Date would roll them over).
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== input) {
      throw new RangeError(`Invalid date: "${input}"`)
    }
    return input
  }
  const date = input instanceof Date ? input : new Date(input)
  if (Number.isNaN(date.getTime())) throw new RangeError(`Invalid date: "${String(input)}"`)
  return date.toISOString().slice(0, 10)
}

/** Stores a day the same way Payload's `dayOnly` picker does: 12:00 UTC on that day. */
export const toDayNoonISO = (input: string | Date): string => `${toDay(input)}T12:00:00.000Z`

/** Adds whole days to a `YYYY-MM-DD` day. */
export const addDays = (day: string, days: number): string => {
  const date = new Date(`${toDay(day)}T00:00:00.000Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

/** Validates and normalizes an inclusive day range. Throws if `end` is before `start`. */
export const toDayRange = (
  startDate: string | Date,
  endDate: string | Date,
): { start: string; end: string } => {
  const start = toDay(startDate)
  const end = toDay(endDate)
  if (end < start) throw new RangeError(`endDate (${end}) must be on or after startDate (${start})`)
  return { start, end }
}

/** Inclusive number of days in a range (same day = 1). */
export const daysInRange = (start: string, end: string): number =>
  Math.round(
    (Date.parse(`${toDay(end)}T00:00:00Z`) - Date.parse(`${toDay(start)}T00:00:00Z`)) / 86_400_000,
  ) + 1

/** Signed whole-day difference `to − from` (same day = 0). */
export const diffDays = (from: string, to: string): number => daysInRange(from, to) - 1
