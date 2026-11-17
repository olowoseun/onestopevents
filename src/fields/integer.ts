import type { NumberFieldSingleValidation } from 'payload'
import { number } from 'payload/shared'

/** Payload's default number validation (required/min/max) plus a whole-number check. */
export const integerValidate: NumberFieldSingleValidation = (value, options) => {
  const base = number(value, options)
  if (base !== true) return base
  if (value != null && !Number.isInteger(value)) return 'Must be a whole number.'
  return true
}
