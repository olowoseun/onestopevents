'use client'

import React from 'react'
import { Search } from 'lucide-react'

import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import type { CatalogCategory } from '@/services/catalog'

export type CatalogFilter = 'all' | 'bundles' | `category-${number}`
export type CatalogSort = 'name' | 'price-asc' | 'price-desc'

export function CatalogFilters({
  categories,
  filter,
  onFilterChange,
  search,
  onSearchChange,
  sort,
  onSortChange,
}: {
  categories: CatalogCategory[]
  filter: CatalogFilter
  onFilterChange: (filter: CatalogFilter) => void
  search: string
  onSearchChange: (search: string) => void
  sort: CatalogSort
  onSortChange: (sort: CatalogSort) => void
}) {
  const tabs: { value: CatalogFilter; label: string }[] = [
    { value: 'all', label: 'All Equipment' },
    { value: 'bundles', label: 'Bundles & Packages' },
    ...categories.map((c) => ({ value: `category-${c.id}` as const, label: c.name })),
  ]

  return (
    <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <div
        className="-mx-4 flex min-w-0 gap-2 overflow-x-auto px-4 pb-1 lg:mx-0 lg:flex-wrap lg:px-0"
        role="tablist"
        aria-label="Equipment categories"
      >
        {tabs.map((tab) => (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={filter === tab.value}
            onClick={() => onFilterChange(tab.value)}
            className={cn(
              'shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none',
              filter === tab.value
                ? 'border-primary bg-primary text-primary-foreground'
                : 'bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div className="flex gap-2">
        <div className="relative flex-1 lg:w-64 lg:flex-none">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            type="search"
            placeholder="Search equipment…"
            aria-label="Search equipment"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            className="pl-9"
          />
        </div>
        <Select value={sort} onValueChange={(v) => onSortChange(v as CatalogSort)}>
          <SelectTrigger aria-label="Sort by" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="name">Name (A–Z)</SelectItem>
            <SelectItem value="price-asc">Price: low to high</SelectItem>
            <SelectItem value="price-desc">Price: high to low</SelectItem>
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}
