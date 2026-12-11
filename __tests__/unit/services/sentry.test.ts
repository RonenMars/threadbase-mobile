/**
 * Tests for the Sentry diagnostics service. Verifies SDK-readiness is
 * unconditional on consent, that beforeSend/beforeBreadcrumb gate passive
 * capture on the standing consent flag, that an explicit one-shot report
 * bypasses that gate for exactly one event, and that feedback is unaffected.
 * The SDK itself is mocked in jest.setup.js.
 */

const DSN = 'https://examplePublicKey@o0.ingest.sentry.io/0'

/**
 * Load the sentry service fresh with a given env, so the module-level DSN /
 * dev-allow reads pick up the test's configuration. Returns the module plus the
 * mocked SDK so assertions can inspect init options.
 */
function loadService(env: Record<string, string | undefined>) {
  let mod!: typeof import('@/services/sentry')
  let sdk!: typeof import('@sentry/react-native')
  jest.isolateModules(() => {
    const prev = { ...process.env }
    for (const [key, value] of Object.entries(env)) {
      // Assigning `undefined` coerces to the string "undefined" on
      // process.env — delete the key instead so "unset" means unset.
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    sdk = require('@sentry/react-native')
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    mod = require('@/services/sentry')
    process.env = prev
  })
  return { mod, sdk }
}

describe('sentry service — SDK readiness is unconditional on consent', () => {
  it('does not initialize when no DSN is configured (even with consent)', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: undefined, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)
    expect(sdk.init).not.toHaveBeenCalled()
  })

  it('does not initialize in a dev environment without the explicit override', async () => {
    // __DEV__ is true under jest; without EXPO_PUBLIC_SENTRY_ALLOW_DEV we bail.
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: undefined })
    await mod.setAnonymousDiagnosticsEnabled(true)
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)
    expect(sdk.init).not.toHaveBeenCalled()
  })

  it('initializes even when consent is OFF — readiness is not gated by consent', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(false)
    expect(sdk.init).toHaveBeenCalledTimes(1)
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)
  })

  it('initializes when consent is ON', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(true)
    expect(sdk.init).toHaveBeenCalledTimes(1)
  })

  it('Sentry.init runs at most once even across repeated consent toggles', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(false)
    await mod.setAnonymousDiagnosticsEnabled(true)
    await mod.setAnonymousDiagnosticsEnabled(false)
    await mod.setAnonymousDiagnosticsEnabled(true)
    expect(sdk.init).toHaveBeenCalledTimes(1)
  })
})

describe('sentry service — defensive init config', () => {
  it('disables every content-capturing feature', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const opts = (sdk.init as jest.Mock).mock.calls[0][0]
    expect(opts.enabled).toBe(true) // the client is always enabled; consent gates via beforeSend/beforeBreadcrumb
    expect(opts.sendDefaultPii).toBe(false)
    expect(opts.attachScreenshot).toBe(false)
    expect(opts.attachViewHierarchy).toBe(false)
    expect(opts.enableCaptureFailedRequests).toBe(false)
    expect(opts.enableUserInteractionTracing).toBe(false)
    expect(opts.enableAutoConsoleLogs).toBe(false)
    expect(opts.replaysSessionSampleRate).toBe(0)
    expect(opts.replaysOnErrorSampleRate).toBe(0)
    expect(opts.tracesSampleRate).toBe(0)
    expect(typeof opts.beforeSend).toBe('function')
    expect(typeof opts.beforeBreadcrumb).toBe('function')
    expect(typeof opts.integrations).toBe('function')
  })

  it('sets enableAutoSessionTracking from the consent value at the first-ever call', async () => {
    const off = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await off.mod.setAnonymousDiagnosticsEnabled(false)
    expect((off.sdk.init as jest.Mock).mock.calls[0][0].enableAutoSessionTracking).toBe(false)

    const on = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await on.mod.setAnonymousDiagnosticsEnabled(true)
    expect((on.sdk.init as jest.Mock).mock.calls[0][0].enableAutoSessionTracking).toBe(true)
  })

  it('arms the native crash handler only when consent was on at launch', async () => {
    const off = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await off.mod.setAnonymousDiagnosticsEnabled(false)
    expect((off.sdk.init as jest.Mock).mock.calls[0][0].enableNativeCrashHandling).toBe(false)

    const on = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await on.mod.setAnonymousDiagnosticsEnabled(true)
    expect((on.sdk.init as jest.Mock).mock.calls[0][0].enableNativeCrashHandling).toBe(true)
  })

  it('filters out risky default integrations', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const opts = (sdk.init as jest.Mock).mock.calls[0][0]
    const defaults = [
      { name: 'Breadcrumbs' },
      { name: 'DeviceContext' },
      { name: 'HttpContext' },
      { name: 'Screenshot' },
      { name: 'ViewHierarchy' },
      { name: 'Dedupe' },
      { name: 'ReactNativeErrorHandlers' },
    ]
    const kept = opts.integrations(defaults).map((i: { name: string }) => i.name)
    expect(kept).not.toContain('Breadcrumbs')
    expect(kept).not.toContain('DeviceContext')
    expect(kept).not.toContain('HttpContext')
    expect(kept).not.toContain('Screenshot')
    expect(kept).not.toContain('ViewHierarchy')
    // Safe ones survive
    expect(kept).toContain('Dedupe')
    expect(kept).toContain('ReactNativeErrorHandlers')
  })

  it('keeps SDK debug logging off during local QA unless explicitly enabled', async () => {
    const { mod, sdk } = loadService({
      EXPO_PUBLIC_SENTRY_DSN: DSN,
      EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1',
      EXPO_PUBLIC_SENTRY_DEBUG: undefined,
    })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const opts = (sdk.init as jest.Mock).mock.calls[0][0]
    expect(opts.debug).toBe(false)
  })

  it('enables SDK debug logging only with the explicit debug override', async () => {
    const { mod, sdk } = loadService({
      EXPO_PUBLIC_SENTRY_DSN: DSN,
      EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1',
      EXPO_PUBLIC_SENTRY_DEBUG: '1',
    })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const opts = (sdk.init as jest.Mock).mock.calls[0][0]
    expect(opts.debug).toBe(true)
  })

  it('sets an anonymous install id and safe tags on consent ON, never PII', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const scope = (sdk as unknown as { __scope: { setUser: jest.Mock; setTag: jest.Mock } }).__scope
    // setUser called with an { id } object only
    const userArg = scope.setUser.mock.calls.find((c: unknown[]) => c[0] && typeof c[0] === 'object')?.[0]
    expect(Object.keys(userArg)).toEqual(['id'])
    expect(typeof userArg.id).toBe('string')
    // Tags applied are safe metadata only
    const tagKeys = scope.setTag.mock.calls.map((c: string[]) => c[0])
    // 'app.platform', not 'platform' — the latter is a reserved Sentry event
    // field, so a tag by that name is shadowed and never becomes queryable.
    expect(tagKeys).toContain('app.platform')
    expect(tagKeys).not.toContain('platform')
    expect(tagKeys).toContain('app.version')
    expect(tagKeys.some((k: string) => k.includes('url') || k.includes('server'))).toBe(false)
  })

  it('does not attach a user identity while the SDK is ready but consent is OFF', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(false)
    const scope = (sdk as unknown as { __scope: { setUser: jest.Mock } }).__scope
    // setUser(null) (clearing) is fine; an { id } identity object is not.
    const identityCalls = scope.setUser.mock.calls.filter((c: unknown[]) => c[0] && typeof c[0] === 'object')
    expect(identityCalls).toHaveLength(0)
  })
})

describe('sentry service — beforeSend gates passive capture on standing consent', () => {
  async function getHooks(consent: boolean) {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(consent)
    const opts = (sdk.init as jest.Mock).mock.calls[0][0]
    return { mod, sdk, beforeSend: opts.beforeSend, beforeBreadcrumb: opts.beforeBreadcrumb }
  }

  it('drops a plain event entirely while consent is OFF', async () => {
    const { beforeSend } = await getHooks(false)
    const event = { event_id: 'x', level: 'error', exception: { values: [{ type: 'Error', value: 'boom' }] } }
    expect(beforeSend(event)).toBeNull()
  })

  it('lets an event through and sanitizes it while consent is ON', async () => {
    const { beforeSend } = await getHooks(true)
    const event = {
      event_id: 'x',
      level: 'error',
      request: { url: 'https://secret.example.com/api?key=tb_live_abc123def456' },
      server_name: 'my-macbook.local',
      extra: { draft: 'my secret prompt' },
      exception: { values: [{ type: 'Error', value: 'boom at https://x.tunnel.io/ws?key=tb_live_zzz' }] },
    }
    const out = beforeSend(event)
    const s = JSON.stringify(out)
    expect(out).not.toBeNull()
    expect(out.request).toBeUndefined()
    expect(out.server_name).toBeUndefined()
    expect(out.extra).toBeUndefined()
    expect(s.includes('tb_live')).toBe(false)
    expect(s.includes('secret.example.com')).toBe(false)
  })

  it('lets a one-shot-tagged event through while consent is OFF, and strips the marker tag', async () => {
    const { beforeSend } = await getHooks(false)
    const event = {
      event_id: 'x',
      level: 'error',
      tags: { 'diagnostics.one_shot': '1' },
      exception: { values: [{ type: 'Error', value: 'boom' }] },
    }
    const out = beforeSend(event)
    expect(out).not.toBeNull()
    expect(out.tags?.['diagnostics.one_shot']).toBeUndefined()
  })

  it('beforeBreadcrumb drops every breadcrumb while consent is OFF', async () => {
    const { beforeBreadcrumb } = await getHooks(false)
    expect(beforeBreadcrumb({ category: 'app.lifecycle', message: 'app_started' })).toBeNull()
  })

  it('beforeBreadcrumb sanitizes and drops http breadcrumbs while consent is ON', async () => {
    const { beforeBreadcrumb } = await getHooks(true)
    expect(beforeBreadcrumb({ category: 'http', data: { url: 'https://x/api' } })).toBeNull()
    expect(beforeBreadcrumb({ category: 'app.lifecycle', message: 'app_started' })).not.toBeNull()
  })
})

describe('sentry service — disabling consent', () => {
  it('clears the user identity and stops passive capture, without closing the client', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(true)

    await mod.setAnonymousDiagnosticsEnabled(false)

    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)
    expect(sdk.close).not.toHaveBeenCalled() // the client stays up — only the consent flag flips
    const scope = (sdk as unknown as { __scope: { setUser: jest.Mock } }).__scope
    expect(scope.setUser).toHaveBeenCalledWith(null)
  })

  it('setAnonymousDiagnosticsEnabled(false) is a no-op-safe call without prior consent', async () => {
    const { mod } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await expect(mod.setAnonymousDiagnosticsEnabled(false)).resolves.toBeUndefined()
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)
  })

  it('does not capture when the SDK never became ready', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: undefined, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    expect(mod.captureHandledError(new Error('x'))).toBeUndefined()
    expect(mod.captureSafeMessage('app_started')).toBeUndefined()
    expect(sdk.captureException).not.toHaveBeenCalled()
    expect(sdk.captureMessage).not.toHaveBeenCalled()
  })
})

describe('sentry service — capture helpers', () => {
  it('captureHandledError scrubs the error before sending (consent ON)', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const id = mod.captureHandledError(new Error('failed to reach https://secret.tunnel.io/ws?key=tb_live_abc'), {
      tag: 'connection_failed',
    })
    expect(id).toBe('evt_exception')
    const capturedError = (sdk.captureException as jest.Mock).mock.calls[0][0]
    expect(capturedError.message.includes('tb_live')).toBe(false)
    expect(capturedError.message.includes('secret.tunnel.io')).toBe(false)
  })

  it('captureSafeMessage rejects non-enum messages', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    expect(mod.captureSafeMessage('This is a free-form message with spaces')).toBeUndefined()
    expect(mod.captureSafeMessage('app_started')).toBe('evt_message')
    expect((sdk.captureMessage as jest.Mock).mock.calls.length).toBe(1)
  })

  it('setConnectionModeTag derives a generic enum and never stores the url', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const scope = (sdk as unknown as { __scope: { setTag: jest.Mock } }).__scope
    scope.setTag.mockClear()
    mod.setConnectionModeTag('http://192.168.1.5:8766')
    expect(scope.setTag).toHaveBeenCalledWith('connection.mode', 'local')
    mod.setConnectionModeTag('https://prod.tunnel.example.com')
    expect(scope.setTag).toHaveBeenCalledWith('connection.mode', 'remote')
  })
})

describe('sentry service — reportOneShot (works independent of standing consent)', () => {
  it('sends a report while consent is OFF, without closing or re-initializing the client', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)

    const eventId = await mod.reportOneShot(new Error('one-shot test'), { tag: 'test' })

    expect(eventId).toBe('evt_exception')
    expect(sdk.init).toHaveBeenCalledTimes(1) // the one unconditional init
    expect(sdk.close).not.toHaveBeenCalled()
    // Standing consent is genuinely unaffected — still off afterward.
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)
  })

  it('tags the event so beforeSend authorizes exactly this one send', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.reportOneShot(new Error('one-shot test'))
    const scopeCallback = (sdk.captureException as jest.Mock).mock.calls[0][1]
    const fakeScope = { setTag: jest.fn() }
    scopeCallback(fakeScope)
    expect(fakeScope.setTag).toHaveBeenCalledWith('diagnostics.one_shot', '1')
  })

  it('does NOT flip the persisted consent setting', async () => {
    // reportOneShot only touches the in-memory Sentry client; the settings
    // store is a separate module it never imports or writes to.
    const { mod } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.reportOneShot(new Error('one-shot test'))
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)
  })

  it('reuses the already-ready client without re-initializing when consent was already ON', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(true)
    ;(sdk.init as jest.Mock).mockClear()

    const eventId = await mod.reportOneShot(new Error('one-shot test'))

    expect(eventId).toBe('evt_exception')
    expect(sdk.init).not.toHaveBeenCalled() // already ready — no re-init
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(true)
  })

  it('returns undefined and sends nothing when no DSN is configured', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: undefined, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    const eventId = await mod.reportOneShot(new Error('one-shot test'))
    expect(eventId).toBeUndefined()
    expect(sdk.init).not.toHaveBeenCalled()
    expect(sdk.captureException).not.toHaveBeenCalled()
  })

  it('returns undefined when the dev environment does not permit reporting', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: undefined })
    const eventId = await mod.reportOneShot(new Error('one-shot test'))
    expect(eventId).toBeUndefined()
    expect(sdk.init).not.toHaveBeenCalled()
  })

  it('scrubs the error before sending, same as captureHandledError', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.reportOneShot(new Error('failed to reach https://secret.tunnel.io/ws?key=tb_live_abc'))
    const capturedError = (sdk.captureException as jest.Mock).mock.calls[0][0]
    expect(capturedError.message.includes('tb_live')).toBe(false)
    expect(capturedError.message.includes('secret.tunnel.io')).toBe(false)
  })

  it('returns undefined (but SDK stays ready) when the capture itself throws', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    ;(sdk.captureException as jest.Mock).mockImplementationOnce(() => {
      throw new Error('boom')
    })
    const eventId = await mod.reportOneShot(new Error('one-shot test'))
    expect(eventId).toBeUndefined()
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)
  })
})

describe('sentry service — submitFeedbackViaSentry (independent of consent, bypasses beforeSend)', () => {
  it('submits feedback while consent is OFF, without closing or re-initializing the client', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    const id = await mod.submitFeedbackViaSentry({ message: 'it broke' })
    expect(id).toBe('evt_feedback')
    expect(sdk.init).toHaveBeenCalledTimes(1)
    expect(sdk.close).not.toHaveBeenCalled()
    expect(mod.isAnonymousDiagnosticsEnabled()).toBe(false)
  })

  it('returns undefined for an empty message without touching the SDK', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    const id = await mod.submitFeedbackViaSentry({ message: '   ' })
    expect(id).toBeUndefined()
    expect(sdk.init).not.toHaveBeenCalled()
  })

  it('returns undefined when no DSN is configured', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_SENTRY_DSN: undefined, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    const id = await mod.submitFeedbackViaSentry({ message: 'it broke' })
    expect(id).toBeUndefined()
    expect(sdk.captureFeedback).not.toHaveBeenCalled()
  })
})

describe('sentry service — EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING', () => {
  it('enforces tracking only with the flag and a DSN', () => {
    expect(loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: '1', EXPO_PUBLIC_SENTRY_DSN: DSN }).mod.isSentryTrackingEnforced()).toBe(true)
    expect(loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: undefined, EXPO_PUBLIC_SENTRY_DSN: DSN }).mod.isSentryTrackingEnforced()).toBe(false)
  })

  it('accepts true in any case, and nothing else', () => {
    for (const value of ['true', 'TRUE', 'True']) {
      expect(loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: value, EXPO_PUBLIC_SENTRY_DSN: DSN }).mod.isSentryTrackingEnforced()).toBe(true)
    }
    for (const value of ['0', 'false', 'yes', '']) {
      expect(loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: value, EXPO_PUBLIC_SENTRY_DSN: DSN }).mod.isSentryTrackingEnforced()).toBe(false)
    }
  })

  it('refuses to load with the flag on and no DSN', () => {
    for (const value of ['1', 'true', 'TRUE']) {
      expect(() => loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: value, EXPO_PUBLIC_SENTRY_DSN: undefined })).toThrow(
        'EXPO_PUBLIC_SENTRY_DSN'
      )
    }
  })

  it('loads without a DSN when tracking is not enforced', () => {
    expect(() => loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: undefined, EXPO_PUBLIC_SENTRY_DSN: undefined })).not.toThrow()
  })

  it('initializes without the ALLOW_DEV override and turns every telemetry feature on', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: '1', EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: undefined })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const opts = (sdk.init as jest.Mock).mock.calls[0][0]
    expect(opts.sendDefaultPii).toBe(false)
    expect(opts).toMatchObject({
      attachScreenshot: true,
      attachViewHierarchy: true,
      enableCaptureFailedRequests: true,
      enableStallTracking: true,
      enableAppHangTracking: true,
      enableLogs: true,
      enableMetrics: true,
      replaysSessionSampleRate: 1,
      replaysOnErrorSampleRate: 1,
      tracesSampleRate: 1,
      profilesSampleRate: 1,
    })
    const integrations = opts.integrations([{ name: 'Breadcrumbs' }])
    expect(integrations.map((i: { name: string }) => i.name)).toEqual(['Breadcrumbs', 'MobileReplay', 'ExpoRouter', 'HttpClient'])
    expect(sdk.expoRouterIntegration).toHaveBeenCalledWith({ enableTimeToInitialDisplay: true })
  })

  it('records API request counters, gauge and duration from http.client spans, without the URL', async () => {
    const handlers: Record<string, (span: object) => void> = {}
    const { mod, sdk } = loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: '1', EXPO_PUBLIC_SENTRY_DSN: DSN })
    ;(sdk.getClient as jest.Mock).mockReturnValue({ on: (hook: string, cb: (span: object) => void) => { handlers[hook] = cb } })
    ;(sdk.spanToJSON as jest.Mock).mockReturnValue({
      op: 'http.client',
      start_timestamp: 1,
      timestamp: 1.25,
      data: { 'http.request.method': 'GET', 'http.response.status_code': 500, url: 'https://host/secret' },
    })
    await mod.setAnonymousDiagnosticsEnabled(true)
    handlers.spanStart({})
    expect(sdk.metrics.gauge).toHaveBeenLastCalledWith('api.requests.in_flight', 1)
    handlers.spanEnd({})
    const attributes = { method: 'GET', status: '500' }
    expect(sdk.metrics.count).toHaveBeenCalledWith('api.requests', 1, { attributes })
    expect(sdk.metrics.gauge).toHaveBeenLastCalledWith('api.requests.in_flight', 0)
    expect(sdk.metrics.distribution).toHaveBeenCalledWith('api.request.duration', 250, { unit: 'millisecond', attributes })
  })

  it('keeps the locked-down config without the flag', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: undefined, EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const opts = (sdk.init as jest.Mock).mock.calls[0][0]
    expect(opts).toMatchObject({ replaysSessionSampleRate: 0, tracesSampleRate: 0, profilesSampleRate: 0, enableLogs: true, enableMetrics: false, attachScreenshot: false })
    expect(sdk.mobileReplayIntegration).not.toHaveBeenCalled()
  })

  describe('environment in a release build', () => {
    const globalWithDev = global as typeof global & { __DEV__: boolean }
    const previousDev = globalWithDev.__DEV__
    beforeEach(() => { globalWithDev.__DEV__ = false })
    afterEach(() => { globalWithDev.__DEV__ = previousDev })

    it('is testing for an enforced build, whatever store it came from', async () => {
      const { mod, sdk } = loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: '1', EXPO_PUBLIC_SENTRY_DSN: DSN })
      await mod.setAnonymousDiagnosticsEnabled(true)
      expect((sdk.init as jest.Mock).mock.calls[0][0].environment).toBe('testing')
    })

    it('follows the distribution without the flag', async () => {
      const { mod, sdk } = loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: undefined, EXPO_PUBLIC_SENTRY_DSN: DSN })
      await mod.setAnonymousDiagnosticsEnabled(true)
      expect((sdk.init as jest.Mock).mock.calls[0][0].environment).toBe('production')
    })
  })
})


describe('API response size log privacy', () => {
  it('allows only fixed routes and byte counts in standard builds, and stops on revocation', async () => {
    const { mod, sdk } = loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: undefined, EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
    await mod.setAnonymousDiagnosticsEnabled(true)
    const filter = (sdk.init as jest.Mock).mock.calls[0][0].beforeSendLog
    mod.logApiPayload('/api/conversations/:id', 123)
    expect(sdk.logger.info).toHaveBeenCalledWith('api.response_size', { api_route: '/api/conversations/:id', response_body_bytes: 123 })
    jest.mocked(sdk.logger.info).mockClear()
    mod.logApiPayload('/api/conversations/private-id', 123)
    expect(sdk.logger.info).not.toHaveBeenCalled()
    const safe = { message: 'api.response_size', attributes: { api_route: '/api/conversations/:id', response_body_bytes: 123, secret: 'private' } }
    expect(filter(safe).attributes).toEqual({ api_route: '/api/conversations/:id', response_body_bytes: 123 })
    expect(filter({ ...safe, message: 'console output' })).toBeNull()
    expect(filter({ ...safe, attributes: { api_route: '/api/conversations/private-id', response_body_bytes: 123 } })).toBeNull()
    expect(filter({ ...safe, attributes: { api_route: '/api/info', response_body_bytes: -1 } })).toBeNull()
    await mod.setAnonymousDiagnosticsEnabled(false)
    expect(filter(safe)).toBeNull()
    mod.logApiPayload('/api/conversations/:id', 123)
    expect(sdk.logger.info).not.toHaveBeenCalled()
    expect(mod.currentDiagnosticsTermsKey()).toBe('standard-2')
  })
})

describe('sentry service — reportQAUpdateCheck', () => {
  afterEach(() => jest.dontMock('@/modules/app-distribution'))

  function reportWith(result: string | null) {
    jest.doMock('@/modules/app-distribution', () => ({ getDistribution: () => null, takeUpdateCheckResult: () => result }))
    return loadService({ EXPO_PUBLIC_ENFORCE_SENTRY_TRACKING: '1', EXPO_PUBLIC_SENTRY_DSN: DSN, EXPO_PUBLIC_SENTRY_ALLOW_DEV: '1' })
  }

  it('reports an update-check outcome worth seeing', async () => {
    const { mod, sdk } = reportWith('failed:NSURLErrorDomain:-1009')
    await mod.setAnonymousDiagnosticsEnabled(true)
    mod.reportQAUpdateCheck()
    expect(sdk.captureMessage).toHaveBeenCalledWith('qa_update:failed:NSURLErrorDomain:-1009', 'info')
  })

  it('sends nothing when there was no newer build', async () => {
    const { mod, sdk } = reportWith('none')
    await mod.setAnonymousDiagnosticsEnabled(true)
    mod.reportQAUpdateCheck()
    expect(sdk.captureMessage).not.toHaveBeenCalled()
  })
})
