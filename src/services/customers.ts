import { APIError, type PayloadRequest } from 'payload'

import type { Customer } from '@/payload-types'

/**
 * Customers with bookings can't be deleted (by anyone): `bookings.customer` is required,
 * so removing the customer would orphan or break their booking history.
 */
export async function assertCustomerDeletable(
  req: PayloadRequest,
  customerId: Customer['id'],
): Promise<void> {
  const { totalDocs } = await req.payload.count({
    collection: 'bookings',
    where: { customer: { equals: customerId } },
    req,
  })
  if (totalDocs > 0) {
    throw new APIError(
      `This customer has ${totalDocs} booking${totalDocs === 1 ? '' : 's'} and cannot be deleted. Delete or reassign the bookings first.`,
      409,
      undefined,
      true,
    )
  }
}
