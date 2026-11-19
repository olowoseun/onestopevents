/**
 * Public storefront catalog (Milestone 5).
 *
 * Loaded through the Local API with `overrideAccess: false` and no user, so the collection and
 * field access rules decide exactly what the public sees: active items without stock or cost
 * fields, active bundles, all categories, public media.
 */
import type { Payload } from 'payload'

import type { Bundle, Category, Item, Media } from '@/payload-types'

export type CatalogCategory = { id: number; name: string; slug: string }

export type CatalogImage = { url: string; alt: string }

export type CatalogItem = {
  id: number
  sku: string
  name: string
  description: string | null
  dimensions: string | null
  dailyRate: number
  categoryId: number | null
  categoryName: string | null
  image: CatalogImage | null
}

export type CatalogBundle = {
  id: number
  sku: string
  name: string
  description: string | null
  bundleDailyRate: number
  image: CatalogImage | null
  contents: { itemId: number; name: string; quantity: number }[]
}

export type PublicCatalog = {
  categories: CatalogCategory[]
  items: CatalogItem[]
  bundles: CatalogBundle[]
}

const firstImage = (images: (number | Media)[] | null | undefined): CatalogImage | null => {
  const media = images?.find((m): m is Media => typeof m === 'object' && m !== null && !!m.url)
  return media?.url ? { url: media.url, alt: media.alt } : null
}

const asDoc = <T extends { id: number }>(value: number | T | null | undefined): T | null =>
  typeof value === 'object' && value !== null ? value : null

export async function getPublicCatalog(payload: Payload): Promise<PublicCatalog> {
  const publicView = { overrideAccess: false, pagination: false, depth: 1 } as const
  // Sequential is fine: three small reads on the pool.
  const categories = await payload.find({ collection: 'categories', sort: 'name', ...publicView })
  const items = await payload.find({ collection: 'items', sort: 'name', ...publicView })
  const bundles = await payload.find({ collection: 'bundles', sort: 'name', ...publicView })

  return {
    categories: categories.docs.map((c: Category) => ({ id: c.id, name: c.name, slug: c.slug })),
    items: items.docs.map((item: Item) => {
      const category = asDoc(item.category)
      return {
        id: item.id,
        sku: item.sku,
        name: item.name,
        description: item.description ?? null,
        dimensions: item.dimensions ?? null,
        dailyRate: item.dailyRate,
        categoryId: category?.id ?? (typeof item.category === 'number' ? item.category : null),
        categoryName: category?.name ?? null,
        image: firstImage(item.images),
      }
    }),
    bundles: bundles.docs.map((bundle: Bundle) => ({
      id: bundle.id,
      sku: bundle.sku,
      name: bundle.name,
      description: bundle.description ?? null,
      bundleDailyRate: bundle.bundleDailyRate,
      image: firstImage(bundle.images),
      // Components the public can't read (archived items) populate as bare ids: skip them.
      contents: (bundle.bundleItems ?? []).flatMap((row) => {
        const item = asDoc(row.item)
        return item ? [{ itemId: item.id, name: item.name, quantity: row.quantityPerBundle }] : []
      }),
    })),
  }
}
