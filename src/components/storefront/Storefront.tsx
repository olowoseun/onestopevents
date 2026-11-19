'use client'

import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Layers } from 'lucide-react'

import { fetchAvailabilityForDates } from '@/actions/availability'
import { addDays, daysInRange } from '@/lib/dates'
import { PUBLIC_MAX_EVENT_DAYS } from '@/lib/public-limits'
import {
  bufferedRange,
  cartKey,
  defaultEventDates,
  type CartLine,
  type LineType,
} from '@/lib/storefront'
import type { PublicCatalog } from '@/services/catalog'
import type { QuoteSuccess } from '@/services/quotes'
import { BundleCard } from './BundleCard'
import { CatalogFilters, type CatalogFilter, type CatalogSort } from './CatalogFilters'
import { ItemCard } from './ItemCard'
import { QuoteCartSheet, type SubmittedQuote } from './QuoteCartSheet'
import { quoteStore } from './quote-store'
import { StoreHeader } from './StoreHeader'

type Availability = { items: Map<number, number>; bundles: Map<number, number> }
type Dates = { startDate: string; endDate: string }

/** Availability as last loaded, tagged with the request it answers. */
type Loaded = { key: string; availability: Availability | null; error: string | null }

const dateProblem = ({ startDate, endDate }: Dates, minDate: string): string | null => {
  if (!startDate || !endDate) return 'Choose your event dates.'
  if (startDate < minDate) return 'Events can start from tomorrow.'
  if (endDate < startDate) return 'The end date must be on or after the start date.'
  if (daysInRange(startDate, endDate) > PUBLIC_MAX_EVENT_DAYS)
    return `Online quotes cover events up to ${PUBLIC_MAX_EVENT_DAYS} days. Contact us for longer hires.`
  return null
}

const matches = (query: string, ...fields: (string | null | undefined)[]) =>
  fields.some((f) => f?.toLowerCase().includes(query))

export function Storefront({ catalog, today }: { catalog: PublicCatalog; today: string }) {
  const minDate = addDays(today, 1)

  /* ── cart + dates: saved per browser, empty during server render / hydration ── */
  const saved = useSyncExternalStore(
    quoteStore.subscribe,
    quoteStore.getSnapshot,
    quoteStore.getServerSnapshot,
  )
  const cart = saved.cart
  // Saved dates that have since passed fall back to the next weekend.
  const dates: Dates =
    saved.dates && saved.dates.startDate >= minDate ? saved.dates : defaultEventDates(today)
  const setDates = (next: Dates) => quoteStore.update((prev) => ({ ...prev, dates: next }))
  const setCart = (change: (previous: CartLine[]) => CartLine[]) =>
    quoteStore.update((prev) => ({ ...prev, cart: change(prev.cart) }))

  const [filter, setFilter] = useState<CatalogFilter>('all')
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<CatalogSort>('name')
  const [cartOpen, setCartOpen] = useState(false)
  const [submitted, setSubmitted] = useState<SubmittedQuote | null>(null)

  const dateError = dateProblem(dates, minDate)

  /* ── live availability for the buffered date window ── */
  const [refreshToken, setRefreshToken] = useState(0)
  const [loaded, setLoaded] = useState<Loaded>({ key: '', availability: null, error: null })
  const requestKey = `${dates.startDate}|${dates.endDate}|${refreshToken}`
  const loading = !dateError && loaded.key !== requestKey
  const availability = loaded.availability
  const fetchError = loading ? null : loaded.error

  useEffect(() => {
    if (dateError) return
    let cancelled = false // a newer date change supersedes this request
    fetchAvailabilityForDates(bufferedRange(dates.startDate, dates.endDate))
      .then((result) => {
        if (cancelled) return
        setLoaded((prev) =>
          result.ok
            ? {
                key: requestKey,
                error: null,
                availability: {
                  items: new Map(result.items.map((i) => [i.itemId, i.availableQty])),
                  bundles: new Map(result.bundles.map((b) => [b.bundleId, b.availableBundles])),
                },
              }
            : { ...prev, key: requestKey, error: result.error },
        )
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded((prev) => ({
            ...prev,
            key: requestKey,
            error: 'Could not load availability. Please retry.',
          }))
        }
      })
    return () => {
      cancelled = true
    }
  }, [dates.startDate, dates.endDate, dateError, requestKey])

  const availableFor = useCallback(
    (lineType: LineType, id: number): number | null => {
      if (!availability || dateError || loading) return null
      const map = lineType === 'bundle' ? availability.bundles : availability.items
      return map.get(id) ?? 0
    },
    [availability, dateError, loading],
  )

  /* ── cart ── */
  const inCart = (lineType: LineType, id: number) =>
    cart.find((l) => l.lineType === lineType && l.id === id)?.quantity ?? 0

  const addToCart = (line: Omit<CartLine, 'quantity'>, quantity: number) =>
    setCart((current) => {
      const key = cartKey(line.lineType, line.id)
      const existing = current.find((l) => cartKey(l.lineType, l.id) === key)
      return existing
        ? current.map((l) =>
            cartKey(l.lineType, l.id) === key ? { ...l, quantity: l.quantity + quantity } : l,
          )
        : [...current, { ...line, quantity }]
    })

  const setQuantity = (line: CartLine, quantity: number) =>
    setCart((current) =>
      current.map((l) =>
        l.lineType === line.lineType && l.id === line.id ? { ...l, quantity } : l,
      ),
    )

  const removeLine = (line: CartLine) =>
    setCart((current) => current.filter((l) => !(l.lineType === line.lineType && l.id === line.id)))

  const cartCount = cart.reduce((sum, l) => sum + l.quantity, 0)

  const onSubmitted = (result: QuoteSuccess) => {
    setSubmitted({ ...result, ...dates, lines: cart })
    setCart(() => [])
  }

  /* ── filtering ── */
  const query = search.trim().toLowerCase()
  const sorter =
    <T extends { name: string }>(rate: (x: T) => number) =>
    (a: T, b: T) =>
      sort === 'price-asc'
        ? rate(a) - rate(b)
        : sort === 'price-desc'
          ? rate(b) - rate(a)
          : a.name.localeCompare(b.name)

  const bundles = useMemo(
    () =>
      catalog.bundles
        .filter(
          (b) =>
            !query ||
            matches(query, b.name, b.sku, b.description, ...b.contents.map((c) => c.name)),
        )
        .sort(sorter((b) => b.bundleDailyRate)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog.bundles, query, sort],
  )

  const items = useMemo(
    () =>
      catalog.items
        .filter((i) => !filter.startsWith('category-') || `category-${i.categoryId}` === filter)
        .filter(
          (i) =>
            !query || matches(query, i.name, i.sku, i.description, i.categoryName, i.dimensions),
        )
        .sort(sorter((i) => i.dailyRate)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [catalog.items, filter, query, sort],
  )

  const showBundles = filter === 'all' || filter === 'bundles'
  const showItems = filter !== 'bundles'

  return (
    <>
      <StoreHeader
        startDate={dates.startDate}
        endDate={dates.endDate}
        minDate={minDate}
        onDatesChange={setDates}
        cartCount={cartCount}
        onOpenCart={() => setCartOpen(true)}
        dateError={dateError}
        loading={loading}
      />

      <div className="mx-auto grid max-w-7xl grid-cols-[minmax(0,1fr)] gap-8 px-4 py-6">
        <section className="grid gap-2">
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
            Everything for your event, delivered
          </h1>
          <p className="max-w-2xl text-muted-foreground">
            Canopies, seating, tables, cutlery and cooking gear. Pick your dates to see live
            availability, build your quote and we&apos;ll confirm within one working day.
          </p>
        </section>

        <CatalogFilters
          categories={catalog.categories}
          filter={filter}
          onFilterChange={setFilter}
          search={search}
          onSearchChange={setSearch}
          sort={sort}
          onSortChange={setSort}
        />

        {fetchError && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
          >
            <span className="text-destructive">{fetchError}</span>
            <button
              type="button"
              className="font-medium underline underline-offset-4"
              onClick={() => setRefreshToken((t) => t + 1)}
            >
              Retry
            </button>
          </div>
        )}

        {showBundles && bundles.length > 0 && (
          <section aria-labelledby="bundles-heading" className="grid gap-4">
            <h2 id="bundles-heading" className="flex items-center gap-2 text-xl font-semibold">
              <Layers className="size-5 text-brand" aria-hidden />
              Featured Bundles
            </h2>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {bundles.map((bundle) => (
                <BundleCard
                  key={bundle.id}
                  bundle={bundle}
                  available={availableFor('bundle', bundle.id)}
                  inCart={inCart('bundle', bundle.id)}
                  onAdd={(qty) =>
                    addToCart(
                      {
                        lineType: 'bundle',
                        id: bundle.id,
                        name: bundle.name,
                        dailyRate: bundle.bundleDailyRate,
                      },
                      qty,
                    )
                  }
                />
              ))}
            </div>
          </section>
        )}

        {showItems && (
          <section aria-labelledby="items-heading" className="grid gap-4">
            <h2 id="items-heading" className="text-xl font-semibold">
              {filter === 'all'
                ? 'Individual Equipment'
                : (catalog.categories.find((c) => `category-${c.id}` === filter)?.name ??
                  'Equipment')}
            </h2>
            {items.length === 0 ? (
              <p className="text-muted-foreground">No equipment matches your search.</p>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {items.map((item) => (
                  <ItemCard
                    key={item.id}
                    item={item}
                    available={availableFor('item', item.id)}
                    inCart={inCart('item', item.id)}
                    onAdd={(qty) =>
                      addToCart(
                        {
                          lineType: 'item',
                          id: item.id,
                          name: item.name,
                          dailyRate: item.dailyRate,
                        },
                        qty,
                      )
                    }
                  />
                ))}
              </div>
            )}
          </section>
        )}

        {filter === 'bundles' && bundles.length === 0 && (
          <p className="text-muted-foreground">No packages match your search.</p>
        )}
      </div>

      <QuoteCartSheet
        open={cartOpen}
        onOpenChange={setCartOpen}
        lines={cart}
        startDate={dates.startDate}
        endDate={dates.endDate}
        datesValid={!dateError}
        availableFor={(line) => availableFor(line.lineType, line.id)}
        onQuantityChange={setQuantity}
        onRemove={removeLine}
        submitted={submitted}
        onSubmitted={onSubmitted}
        onShortfall={() => setRefreshToken((t) => t + 1)}
        onStartNew={() => {
          setSubmitted(null)
          setCartOpen(false)
        }}
      />
    </>
  )
}
