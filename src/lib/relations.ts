/** Extracts the ID from a relationship value that may be an ID or a populated document. */
export const relationId = (value: unknown): number | undefined => {
  if (typeof value === 'number') return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  if (typeof value === 'object' && value !== null && 'id' in value) return relationId(value.id)
  return undefined
}
