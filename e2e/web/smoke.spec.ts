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

async function fillManualForm(page: Page, token: string) {
  await page.getByTestId('onboarding-web-yes').click({ timeout: 20_000 })
  await page.getByTestId('onboarding-web-swap').click()
  await page.getByTestId('onboarding-connect-url-input').fill(SERVER_URL)
  await page.getByTestId('onboarding-connect-token-input').fill(token)
  await page.getByTestId('onboarding-connect-handshake-cta').click()
}

async function connectFrom(page: Page, address: string) {
  // The hosted app answers every address with index.html; `expo serve` answers 404.
  await page.route(`${ORIGIN}/session/**`, (route) => route.fulfill({ path: 'dist/index.html' }))
  // Chromium does not know where a fulfilled page came from, so it asks before letting it reach loopback.
  await page.context().grantPermissions(['local-network-access'])
  await page.goto(address)
  await fillManualForm(page, 'mock-key-123')
  await page.getByTestId('pair-confirm-add-btn').click({ timeout: 15_000 })
}

async function tabTo(page: Page, testId: string) {
  const target = page.getByTestId(testId)
  for (let presses = 0; presses < 25; presses += 1) {
    await page.keyboard.press('Tab')
    if (await target.evaluate((element) => element === document.activeElement)) return
  }
  throw new Error(`Tab never reached ${testId}`)
}

test('a first visit asks one question', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('Do you already run a Threadbase streamer?')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('onboarding-web-yes')).toBeVisible()
  await expect(page.getByTestId('onboarding-web-not-yet')).toBeVisible()
})

test.describe('in a Hebrew browser', () => {
  test.use({ locale: 'he-IL' })

  test('a first visit is in Hebrew and right to left', async ({ page }) => {
    await page.goto('/')
    const title = page.getByText('כבר פועל אצלכם סטרימר של Threadbase?')
    await expect(title).toBeVisible({ timeout: 20_000 })
    await expect(title).toHaveCSS('direction', 'rtl')

    await page.getByTestId('onboarding-web-yes').click()
    const form = await page.getByTestId('onboarding-connect-link-input').boundingBox()
    const requirements = await page.getByText('לדפדפן דרושים קודם שלושה דברים:').boundingBox()
    expect(requirements!.x).toBeGreaterThan(form!.x + form!.width)
  })
})

test('manual pairing reaches the hub and survives a reload', async ({ page }) => {
  await page.goto('/')
  await fillManualForm(page, 'mock-key-123')
  await page.getByTestId('pair-confirm-add-btn').click({ timeout: 15_000 })
  await expect(page.getByTestId('hub-screen')).toBeVisible({ timeout: 15_000 })

  await page.reload()
  await expect(page.getByTestId('hub-screen')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('session-row-session-def456')).toBeVisible({ timeout: 15_000 })
})

test('a rejected key shows the error and saves nothing', async ({ page }) => {
  await page.goto('/')
  await fillManualForm(page, 'wrong-token-000')
  await expect(page.getByText('The server rejected this API key')).toBeVisible({ timeout: 15_000 })
  await expect(page.getByTestId('onboarding-connect-handshake-cta')).toBeVisible()
  await expect(page.getByTestId('pair-confirm-add-btn')).toHaveCount(0)

  await page.goto('/')
  await expect(page.getByTestId('onboarding-web-yes')).toBeVisible({ timeout: 20_000 })
})

test('a session link opens once a server is connected, and back shows the list', async ({ page }) => {
  await connectFrom(page, '/session/session-def456')
  await expect(page.getByTestId('session-detail-screen')).toBeVisible({ timeout: 15_000 })

  await page.goBack()
  await page.getByTestId('leave-notice-close').click()
  await expect(page.getByTestId('session-row-session-def456').filter({ visible: true })).toHaveCount(1, { timeout: 15_000 })
  await expect(page).toHaveURL(`${ORIGIN}/`)
})

test('a session link for another server ends at the list', async ({ page }) => {
  await connectFrom(page, '/session/session-def456?server=srv_elsewhere')
  await expect(page.getByTestId('session-row-session-def456')).toBeVisible({ timeout: 15_000 })
  await expect(page).toHaveURL(`${ORIGIN}/`)
  await expect(page.getByTestId('session-detail-screen')).toHaveCount(0)
})

test('both steps work with the keyboard alone', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByTestId('onboarding-web-yes')).toBeVisible({ timeout: 20_000 })
  await tabTo(page, 'onboarding-language-option-ru')
  await page.keyboard.press('Space')
  await expect(page.getByText('У вас уже запущен стример Threadbase?')).toBeVisible()
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Enter')
  await expect(page.getByText('Do you already run a Threadbase streamer?')).toBeVisible()

  await tabTo(page, 'onboarding-web-yes')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('onboarding-web-title-connect')).toBeFocused()

  await tabTo(page, 'onboarding-web-back')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('onboarding-web-title-ask')).toBeFocused()

  await tabTo(page, 'onboarding-web-yes')
  await page.keyboard.press('Enter')
  await tabTo(page, 'onboarding-connect-link-input')
  await page.keyboard.type('not-a-pairing-link')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('onboarding-connect-error')).toBeVisible()
})

for (const width of [390, 768, 1440]) {
  test(`the first screen does not scroll sideways at ${width} pixels`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/')
    const screen = page.getByTestId('onboarding-web')
    const overflow = () => screen.evaluate((element) => element.scrollWidth - element.clientWidth)
    await expect(page.getByTestId('onboarding-web-yes')).toBeVisible({ timeout: 20_000 })
    expect(await overflow()).toBe(0)
    await page.getByTestId('onboarding-web-yes').click()
    expect(await overflow()).toBe(0)
    await page.getByTestId('onboarding-web-swap').click()
    expect(await overflow()).toBe(0)
  })
}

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

  test('notification health leads to Settings, which offers no push or biometric lock', async ({ page }) => {
    await page.route(`${ORIGIN}/notification-health`, (route) => route.fulfill({ path: 'dist/index.html' }))
    await page.goto('/notification-health')
    await expect(page.getByTestId('settings-add-server-btn')).toBeVisible({ timeout: 20_000 })
    await expect(page).toHaveURL(`${ORIGIN}/settings`)
    await expect(page.getByTestId('settings-send-test-notification')).toHaveCount(0)
    await expect(page.getByTestId('settings-biometric-lock-toggle')).toHaveCount(0)
  })
})

test.describe('QR scanner in a browser without BarcodeDetector', () => {
  test.use({ permissions: ['camera'], storageState: SEEDED })

  test('loads the decoder from this origin and contacts no third party', async ({ page }) => {
    await page.addInitScript(() => Reflect.deleteProperty(window, 'BarcodeDetector'))
    const thirdParty: string[] = []
    page.on('request', (request) => {
      const { protocol, hostname } = new URL(request.url())
      if (/^https?:$/.test(protocol) && hostname !== '127.0.0.1') thirdParty.push(request.url())
    })

    await page.goto('/')
    await page.getByTestId('hub-settings-btn').click({ timeout: 20_000 })
    const wasmRequest = page.waitForRequest(/zxing_reader[^/]*\.wasm/, { timeout: 30_000 })
    await page.getByTestId('settings-scan-qr-btn').click()

    expect((await wasmRequest).url().startsWith(ORIGIN)).toBe(true)
    expect(thirdParty).toEqual([])
  })
})
