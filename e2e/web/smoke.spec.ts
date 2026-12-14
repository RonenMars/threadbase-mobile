import { test, expect, type Page } from '@playwright/test'

const ORIGIN = 'http://127.0.0.1:4173'
const SERVER_URL = 'http://127.0.0.1:7071'

const SEEDED = {
  cookies: [],
  origins: [
    {
      origin: ORIGIN,
      localStorage: [
        {
          name: 'threadbase_servers',
          value: JSON.stringify({
            list: [{ id: 'srv_smoke', url: SERVER_URL, label: 'Mock' }],
            displayedServerIds: ['srv_smoke'],
            hasEverHadServer: true,
          }),
        },
        { name: 'threadbase_api_key_srv_smoke', value: 'mock-key-123' },
      ],
    },
  ],
}

let pageErrors: Error[] = []

test.beforeEach(({ page }) => {
  pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(error))
})

test.afterEach(() => {
  expect(pageErrors, 'uncaught page errors').toEqual([])
})

async function startManualPairing(page: Page, token: string) {
  await page.goto('/')
  await page.getByTestId('onboarding-language-cta').click()
  await page.getByTestId('onboarding-welcome-cta').click()
  await page.getByTestId('onboarding-connect-paste-card').click()
  await page.getByTestId('onboarding-connect-url-input').fill('127.0.0.1:7071')
  await page.getByTestId('onboarding-connect-token-input').fill(token)
  await page.getByTestId('onboarding-connect-handshake-cta').click()
}

test('fresh boot reaches onboarding', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('onboarding-language-cta')).toBeVisible({ timeout: 20_000 })
})

test('manual pairing reaches the hub and survives a reload', async ({ page }) => {
  await startManualPairing(page, 'mock-key-123')
  await page.getByTestId('pair-confirm-add-btn').click({ timeout: 15_000 })
  await page.getByTestId('onboarding-notifications-cta').click({ timeout: 15_000 })
  await page.getByTestId('onboarding-done-cta').click({ timeout: 15_000 })
  await expect(page.getByTestId('hub-screen')).toBeVisible({ timeout: 15_000 })

  await page.reload()
  await expect(page.getByTestId('hub-screen')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('session-row-session-def456')).toBeVisible({ timeout: 15_000 })
})

test('a rejected key shows the error and does not pair', async ({ page }) => {
  await startManualPairing(page, 'wrong-token-000')
  await expect(page.getByText('The server rejected this API key')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('onboarding-connect-handshake-cta')).toBeVisible()
  await expect(page.getByTestId('pair-confirm-add-btn')).toHaveCount(0)
})

test.describe('with a seeded server', () => {
  test.use({ storageState: SEEDED })

  test('hub lists sessions', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByTestId('hub-screen')).toBeVisible({ timeout: 20_000 })
    await expect(page.getByTestId('session-row-session-def456')).toBeVisible({ timeout: 15_000 })
  })

  test('open a conversation and read its messages', async ({ page }) => {
    await page.goto('/')
    // Old fixture conversations land in month-N (or year-YYYY once the calendar
    // year turns) buckets, so the key moves with the date; all of them start collapsed.
    const oldBuckets = page.locator('[data-testid^="day-bucket-month-"], [data-testid^="day-bucket-year-"]')
    await expect(oldBuckets.first()).toBeVisible({ timeout: 20_000 })
    for (const bucket of await oldBuckets.all()) await bucket.click()
    await page.getByTestId('conversation-row-conv-111').click()
    await expect(
      page.getByText('Can you summarize the checkout retry telemetry before the release?'),
    ).toBeVisible({ timeout: 15_000 })
  })

  test('open a session', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('session-row-session-def456').click({ timeout: 20_000 })
    await expect(page.getByTestId('session-detail-screen')).toBeVisible({ timeout: 15_000 })
  })
})

test.describe('QR scanner in a browser without BarcodeDetector', () => {
  test.use({ permissions: ['camera'] })

  test('loads the decoder from this origin and contacts no third party', async ({ page }) => {
    await page.addInitScript(() => Reflect.deleteProperty(window, 'BarcodeDetector'))
    const thirdParty: string[] = []
    page.on('request', (request) => {
      const { protocol, hostname } = new URL(request.url())
      if (/^https?:$/.test(protocol) && hostname !== '127.0.0.1') thirdParty.push(request.url())
    })

    await page.goto('/')
    await page.getByTestId('onboarding-language-cta').click()
    await page.getByTestId('onboarding-welcome-cta').click()
    const wasmRequest = page.waitForRequest(/zxing_reader[^/]*\.wasm/, { timeout: 30_000 })
    await page.getByTestId('onboarding-connect-qr-card').click()
    await page.getByText('Open camera', { exact: true }).click()

    expect((await wasmRequest).url().startsWith(ORIGIN)).toBe(true)
    expect(thirdParty).toEqual([])
  })
})

const widthOf = async (page: Page) => (await page.getByTestId('docked-sidebar').boundingBox())?.width

test.describe('with the list docked', () => {
  test.use({ storageState: SEEDED, viewport: { width: 1512, height: 900 } })

  async function dragHandle(page: Page, dx: number) {
    const box = await page.getByTestId('sidebar-resize-handle').boundingBox()
    if (!box) throw new Error('no resize handle')
    const x = box.x + box.width / 2
    await page.mouse.move(x, 450)
    await page.mouse.down()
    await page.mouse.move(x + dx, 450, { steps: 5 })
    await page.mouse.up()
  }

  test('drags to a new width, within limits, and keeps it after a reload', async ({ page }) => {
    await page.goto('/')
    await expect.poll(() => widthOf(page)).toBe(400)
    await dragHandle(page, 120)
    await expect.poll(() => widthOf(page)).toBe(520)
    await page.reload()
    await expect.poll(() => widthOf(page)).toBe(520)
    await dragHandle(page, -500)
    await expect.poll(() => widthOf(page)).toBe(300)
    await page.getByTestId('sidebar-resize-handle').focus()
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => widthOf(page)).toBe(316)
  })

  test('collapses to an icon rail and expands from it', async ({ page }) => {
    await page.goto('/')
    await page.getByTestId('session-row-session-def456').click()
    await page.getByTestId('sidebar-collapse-btn').click()
    await expect.poll(() => widthOf(page)).toBe(56)
    await expect(page.getByTestId('session-detail-screen')).toBeVisible()
    await page.getByTestId('rail-projects').hover()
    await expect(page.getByTestId('rail-projects-tooltip')).toBeVisible()
    // Not reload(): `expo serve` answers 404 for a deep link.
    await page.goto('/')
    await expect.poll(() => widthOf(page)).toBe(56)
    await page.getByTestId('sidebar-expand-btn').click()
    await expect.poll(() => widthOf(page)).toBe(400)
    await expect(page.getByTestId('session-row-session-def456')).toBeVisible()
  })

  test('in a right-to-left language, dragging left widens the list', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('threadbase_settings', JSON.stringify({ locale: 'he' })))
    await page.goto('/')
    await expect.poll(() => widthOf(page)).toBe(400)
    await dragHandle(page, -100)
    await expect.poll(() => widthOf(page)).toBe(500)
  })
})

test.describe('on half a laptop screen', () => {
  const seedSettings = (page: Page, settings: object) =>
    page.addInitScript((value) => localStorage.setItem('threadbase_settings', value), JSON.stringify(settings))

  test.describe('at 1280px', () => {
    test.use({ storageState: SEEDED, viewport: { width: 1280, height: 800 } })

    test('the list stays docked beside an open session', async ({ page }) => {
      await page.goto('/')
      await page.getByTestId('session-row-session-def456').click()
      await expect(page.getByTestId('session-detail-screen')).toBeVisible()
      await expect.poll(() => widthOf(page)).toBe(400)
    })
  })

  test.describe('at 1100px', () => {
    test.use({ storageState: SEEDED, viewport: { width: 1100, height: 800 } })

    test('a list saved wider on a bigger window leaves the session 400px', async ({ page }) => {
      await seedSettings(page, { sidebarWidth: 720 })
      await page.goto('/')
      await expect.poll(() => widthOf(page)).toBe(1100 - 48 - 400)
    })
  })

  test.describe('at 960px', () => {
    test.use({ storageState: SEEDED, viewport: { width: 960, height: 800 } })

    test('an open session leaves the rail, and the list opens over it', async ({ page }) => {
      await page.goto('/')
      await expect.poll(() => widthOf(page)).toBe(400)
      await page.getByTestId('session-row-session-def456').click()
      await expect.poll(() => widthOf(page)).toBe(56)
      const session = page.getByTestId('session-detail-screen')
      const before = await session.boundingBox()

      await page.getByTestId('sidebar-expand-btn').click()
      await expect.poll(() => widthOf(page)).toBe(400)
      expect(await session.boundingBox()).toEqual(before)
      // Picking the session that is already open closes the list too.
      await page.getByTestId('session-row-session-def456').click()
      await expect.poll(() => widthOf(page)).toBe(56)

      await page.getByTestId('sidebar-expand-btn').click()
      await page.keyboard.press('Escape')
      await expect.poll(() => widthOf(page)).toBe(56)

      await page.getByTestId('sidebar-expand-btn').click()
      await page.mouse.click(800, 400)
      await expect.poll(() => widthOf(page)).toBe(56)

      await page.getByTestId('sidebar-expand-btn').click()
      await page.getByTestId('sidebar-collapse-btn').click()
      await expect.poll(() => widthOf(page)).toBe(56)

      // None of that was saved as the user's choice: a fresh load docks the list.
      await page.goto('/')
      await expect.poll(() => widthOf(page)).toBe(400)
    })
  })

  test.describe('at 799px', () => {
    test.use({ storageState: SEEDED, viewport: { width: 799, height: 800 } })

    test('the list is a screen of its own', async ({ page }) => {
      await page.goto('/')
      await expect(page.getByTestId('session-row-session-def456')).toBeVisible({ timeout: 20_000 })
      await expect(page.getByTestId('docked-sidebar')).toHaveCount(0)
    })
  })
})
