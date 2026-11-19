import React from 'react'
import Image from 'next/image'
import { Package } from 'lucide-react'

import type { CatalogImage as CatalogImageData } from '@/services/catalog'

/** Card photo, or a neutral placeholder when nothing has been uploaded yet. */
export function CatalogImage({ image, name }: { image: CatalogImageData | null; name: string }) {
  return (
    <div className="relative aspect-[4/3] overflow-hidden rounded-t-xl bg-muted">
      {image ? (
        <Image
          src={image.url}
          alt={image.alt || name}
          fill
          sizes="(min-width: 1280px) 25vw, (min-width: 640px) 50vw, 100vw"
          className="object-cover"
        />
      ) : (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-muted-foreground">
          <Package className="size-10" aria-hidden />
          <span className="text-xs">Photo coming soon</span>
        </div>
      )}
    </div>
  )
}
