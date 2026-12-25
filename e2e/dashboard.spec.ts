import AxeBuilder from '@axe-core/playwright'
import { expect, test, type Page } from '@playwright/test'

async function signIn(page: Page, path = '/') {
  await page.goto(path)
  await page.getByLabel('API key').fill('hk_dev_local_only')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('status')).toHaveText('Live')
}
const receiver = (page: Page, name: string) => page.getByRole('region', { name, exact: true })
const mode = (page: Page, name: string, value: string) => receiver(page, name).getByRole('button', { name: value }).click()

let problems: string[] = []
test.beforeEach(({ page }) => {
  problems = []
  page.on('pageerror', (error) => problems.push(error.message))
  page.on('console', (message) => { if (message.type() === 'error') problems.push(message.text()) })
})

test('rejects a wrong key, then signs in and out', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('API key').fill('wrong')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByRole('alert')).toHaveText('Missing or invalid API key')
  await signIn(page)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByLabel('API key')).toBeVisible()
})

test('an outage opens the circuit, and recovery drains the queue', async ({ page }) => {
  await signIn(page, '/lab')
  await page.getByRole('button', { name: 'Create receivers' }).click()
  await mode(page, 'Email service', 'down')
  await page.getByRole('button', { name: 'Send 50 events' }).click()
  await expect(receiver(page, 'Email service')).toContainText(/Circuit open|Testing recovery/)
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/outage.png` })
  await expect(receiver(page, 'Billing service')).toContainText('accepted50')
  await mode(page, 'Email service', 'healthy')
  await expect(receiver(page, 'Email service')).toContainText('Healthy', { timeout: 10_000 })
  await expect(receiver(page, 'Email service')).toContainText('waiting0', { timeout: 10_000 })
  expect(problems).toEqual([])
})

test('dead letters can be inspected and replayed', async ({ page }) => {
  await signIn(page, '/lab')
  await mode(page, 'Billing service', 'flaky')
  await page.getByRole('button', { name: 'Send 50 events' }).click()
  await page.getByRole('link', { name: /Dead letters/ }).click()
  await expect(page.getByRole('button', { name: 'Replay', exact: true }).first()).toBeVisible({ timeout: 10_000 })
  await page.getByRole('row').nth(1).getByRole('link').click()
  await expect(page.getByText('Attempt 2,').first()).toBeVisible()

  await page.getByRole('link', { name: 'Chaos Lab' }).click()
  await mode(page, 'Billing service', 'healthy')
  await expect(receiver(page, 'Billing service')).toContainText('waiting0', { timeout: 10_000 })
  await page.getByRole('link', { name: /Dead letters/ }).click()
  await page.getByRole('button', { name: 'Replay all' }).click()
  await expect(page.getByText('Nothing here.')).toBeVisible()
  await page.getByRole('link', { name: 'Chaos Lab' }).click()
  await expect(receiver(page, 'Billing service')).toContainText('accepted100', { timeout: 10_000 })
  expect(problems).toEqual([])
})

test('endpoints: refuses internal URLs, then creates, disables and deletes', async ({ page }) => {
  await signIn(page, '/endpoints')
  await page.getByRole('button', { name: 'Add endpoint' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name').fill('Shop')
  await dialog.getByLabel('URL').fill('http://169.254.169.254/latest')
  await dialog.getByRole('button', { name: 'Add endpoint' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('URL points to a private network address')
  await dialog.getByLabel('URL').fill('https://example.com/hook')
  await dialog.getByLabel('Event types').fill('never.sent')
  await dialog.getByRole('button', { name: 'Add endpoint' }).click()
  await expect(dialog.getByText(/^whsec_/)).toBeVisible()
  await dialog.getByRole('button', { name: "I've saved it" }).click()

  const row = page.getByRole('listitem', { name: 'Shop' })
  await row.getByRole('button', { name: 'Disable' }).click()
  await expect(row).toContainText('Disabled')
  await row.getByRole('button', { name: 'Delete' }).click()
  await page.keyboard.press('Escape')
  await expect(row).toBeVisible()
  await row.getByRole('button', { name: 'Delete' }).click()
  await dialog.getByRole('button', { name: 'Delete endpoint' }).click()
  await expect(row).toHaveCount(0)
})

test('a visitor can try the demo without a key, but not add endpoints', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Try the demo' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Chaos Lab' })).toBeVisible()
  await page.getByRole('button', { name: 'Send 50 events' }).click()
  await expect(receiver(page, 'Billing service')).toContainText('accepted50', { timeout: 10_000 })
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/demo.png` })
  await page.getByRole('link', { name: 'Endpoints' }).click()
  await expect(page.getByRole('listitem', { name: 'Billing service' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Add endpoint|Disable|Delete/ })).toHaveCount(0)
  const { violations } = await new AxeBuilder({ page }).analyze()
  expect(violations.map((v) => v.id)).toEqual([])
  expect(problems).toEqual([])
})

test('the theme choice survives a reload', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' })
  await signIn(page)
  await page.getByRole('button', { name: 'Use dark theme' }).click()
  await page.reload()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
})

for (const colorScheme of ['light', 'dark'] as const) {
  for (const [device, viewport] of Object.entries({ phone: { width: 375, height: 760 }, desktop: { width: 1360, height: 860 } })) {
    test(`every page fits and is accessible: ${device}, ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' })
      const check = async (name: string) => {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
        expect.soft(overflow, `${name} scrolls sideways`).toBeLessThanOrEqual(0)
        const { violations } = await new AxeBuilder({ page }).analyze()
        expect.soft(violations.map((v) => `${name}: ${v.id} ${v.nodes[0]?.html}`)).toEqual([])
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}-${device}-${colorScheme}.png`, fullPage: true })
      }
      await page.goto('/')
      await expect(page.getByRole('button', { name: 'Try the demo' })).toBeVisible()
      await check('sign-in')
      await signIn(page)
      for (const [link, heading] of [['Overview', 'Overview'], ['Events', 'Events'], ['Endpoints', 'Endpoints'], ['Dead letters', 'Dead letters'], ['Chaos Lab', 'Chaos Lab']] as const) {
        await page.getByRole('navigation').getByRole('link', { name: link }).click()
        await expect(page.getByRole('heading', { level: 1, name: heading })).toBeVisible()
        await expect(page.getByText('Loading', { exact: true })).toHaveCount(0)
        await check(heading)
      }
      await page.getByRole('navigation').getByRole('link', { name: 'Events' }).click()
      await page.getByRole('row').nth(1).getByRole('link').click()
      await expect(page.getByRole('heading', { name: 'Payload' })).toBeVisible()
      await check('event')
    })
  }
}
