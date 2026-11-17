import type { DateField, FieldHook } from 'payload'

import { toDayNoonISO } from '@/lib/dates'

/** Stores day-only dates as 12:00 UTC, matching Payload's `dayOnly` admin picker. */
export const normalizeDay: FieldHook = ({ value }) =>
  typeof value === 'string' || value instanceof Date ? toDayNoonISO(value) : value

/** A day-only date field normalized to 12:00 UTC. */
export const dayDateField = (
  name: string,
  overrides: Omit<Partial<DateField>, 'name' | 'type'> = {},
): DateField => ({
  ...overrides,
  name,
  type: 'date',
  admin: {
    ...overrides.admin,
    date: { pickerAppearance: 'dayOnly', displayFormat: 'd MMM yyyy', ...overrides.admin?.date },
  },
  hooks: {
    ...overrides.hooks,
    beforeValidate: [normalizeDay, ...(overrides.hooks?.beforeValidate ?? [])],
  },
})
