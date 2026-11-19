import { test, expect } from '@playwright/test'

test.describe('Frontend', () => {
  test('can go on homepage', async ({ page }) => {
    await page.goto('/')

    await expect(page).toHaveTitle(/OneStop Events/)
    await expect(page.locator('h1').first()).toHaveText('OneStop Events')
  })
})
