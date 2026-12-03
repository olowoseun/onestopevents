import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

import type { Category, Item } from '@/payload-types'
import {
  createTestCategory,
  createTestItem,
  getTestPayload,
  TEST_EMAIL_DOMAIN,
} from '../helpers/payload-test-env'

/**
 * Storefront end to end against the test database: live availability for the default dates,
 * add to quote, submit, confirmation with a booking number.
 */
test.describe('Storefront', () => {
  const tag = randomUUID().slice(0, 8)
  const email = `e2e-quote-${tag}${TEST_EMAIL_DOMAIN}`
  let category: Category
  let item: Item

  test.beforeAll(async () => {
    category = await createTestCategory(`E2E Seating ${tag}`)
    item = await createTestItem({
      name: `E2E Chiavari Chair ${tag}`,
      category: category.id,
      totalOwned: 40,
      dailyRate: 3,
      dimensions: '40 × 40 × 92 cm',
    })
  })

  test.afterAll(async () => {
    const payload = await getTestPayload()
    const customers = await payload.find({
      collection: 'customers',
      where: { email: { equals: email } },
      depth: 0,
    })
    for (const customer of customers.docs) {
      await payload.delete({ collection: 'bookings', where: { customer: { equals: customer.id } } })
      await payload.delete({ collection: 'customers', id: customer.id })
    }
    await payload.delete({ collection: 'items', id: item.id })
    await payload.delete({ collection: 'categories', id: category.id })
  })

  test('shows live availability and submits a quote request', async ({ page }) => {
    await page.goto('/')
    await expect(page).toHaveTitle(/OneStop Events/)
    await expect(page.getByLabel('Event start')).toBeVisible()
    await expect(page.getByLabel('Event end')).toBeVisible()

    await page.getByRole('tab', { name: category.name }).click()
    const card = page.locator('[data-slot="card"]', { hasText: item.name })
    await expect(card.getByText('40 Available')).toBeVisible()
    await expect(card.getByText('£3.00')).toBeVisible()

    await card.getByRole('spinbutton', { name: `Quantity of ${item.name}` }).fill('10')
    await card.getByRole('button', { name: 'Add to Quote' }).click()
    await expect(card.getByRole('spinbutton', { name: `Quantity of ${item.name}` })).toHaveValue(
      '1',
    )

    await page
      .getByRole('button', { name: /quote cart/i })
      .first()
      .click()
    const sheet = page.getByRole('dialog')
    await expect(sheet.getByText(item.name)).toBeVisible()
    await expect(sheet.getByText('£60.00').first()).toBeVisible() // 10 × £3 × 2 days

    await sheet.getByLabel('Full name').fill('E2E Customer')
    await sheet.getByLabel('Email').fill(email)
    await sheet.getByLabel('Phone').fill('+000 117 496 0000')
    await sheet.getByLabel('Venue / delivery address').fill('1 Test Lane, Testville')
    await sheet.getByRole('button', { name: 'Request Quote' }).click()

    await expect(sheet.getByText('Quote request received')).toBeVisible()
    await expect(sheet.getByTestId('booking-number')).toHaveText(/^ORD-\d{4}-\d{4}$/)
    await sheet.getByRole('button', { name: 'Start New Quote' }).click()
    await expect(page.getByRole('dialog')).toBeHidden()
  })
})
