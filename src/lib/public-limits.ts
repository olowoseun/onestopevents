/** Limits for anonymous storefront visitors (client-safe; enforced again on the server). */

/** Longest range anonymous visitors may query availability for (staff keep 366 days). */
export const PUBLIC_MAX_RANGE_DAYS = 90

/**
 * Longest event a public quote may request: its buffered window (1 transit day before, 1
 * cleaning day after) must still fit in `PUBLIC_MAX_RANGE_DAYS`, since the storefront checks
 * availability over the buffered window.
 */
export const PUBLIC_MAX_EVENT_DAYS = PUBLIC_MAX_RANGE_DAYS - 2
