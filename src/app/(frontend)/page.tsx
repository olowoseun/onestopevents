import React from 'react'
import { getPayload } from 'payload'

import config from '@payload-config'
import { Storefront } from '@/components/storefront/Storefront'
import { toDay } from '@/lib/dates'
import { getPublicCatalog } from '@/services/catalog'

// Catalog reads hit the database: render per request (availability itself loads live).
export const dynamic = 'force-dynamic'

export default async function HomePage() {
  const payload = await getPayload({ config })
  const catalog = await getPublicCatalog(payload)
  return <Storefront catalog={catalog} today={toDay(new Date())} />
}
