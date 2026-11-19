/**
 * The visitor's quote cart and event dates, kept in memory and mirrored to localStorage so
 * they survive a reload. Read through `useSyncExternalStore`: the server (and hydration) see
 * an empty cart, then the client switches to the saved one without a mismatch.
 *
 * Storage is best effort: private windows or blocked storage just mean the cart lasts for
 * this visit only.
 */
import type { CartLine } from '@/lib/storefront'

export type SavedDates = { startDate: string; endDate: string }
export type SavedQuote = { cart: CartLine[]; dates: SavedDates | null }

const STORAGE_KEY = 'onestop-quote-cart-v1'
const EMPTY: SavedQuote = { cart: [], dates: null }

let current: SavedQuote | null = null
const listeners = new Set<() => void>()

const isCartLine = (value: unknown): value is CartLine => {
  if (typeof value !== 'object' || value === null) return false
  const v = value as Record<string, unknown>
  return (
    (v.lineType === 'item' || v.lineType === 'bundle') &&
    typeof v.id === 'number' &&
    typeof v.name === 'string' &&
    typeof v.dailyRate === 'number' &&
    typeof v.quantity === 'number' &&
    v.quantity >= 1
  )
}

const load = (): SavedQuote => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (typeof parsed !== 'object' || parsed === null) return EMPTY
    const { cart, dates } = parsed as { cart?: unknown; dates?: unknown }
    const validDates =
      typeof dates === 'object' &&
      dates !== null &&
      typeof (dates as SavedDates).startDate === 'string' &&
      typeof (dates as SavedDates).endDate === 'string'
        ? (dates as SavedDates)
        : null
    return { cart: Array.isArray(cart) ? cart.filter(isCartLine) : [], dates: validDates }
  } catch {
    return EMPTY
  }
}

export const quoteStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  },
  getSnapshot(): SavedQuote {
    current ??= load()
    return current
  },
  getServerSnapshot(): SavedQuote {
    return EMPTY
  },
  update(change: (previous: SavedQuote) => SavedQuote): void {
    current = change(quoteStore.getSnapshot())
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(current))
    } catch {
      // Storage unavailable: keep the in-memory copy.
    }
    for (const listener of listeners) listener()
  },
}
