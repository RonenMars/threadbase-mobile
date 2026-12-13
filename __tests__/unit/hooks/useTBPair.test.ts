import { Platform } from 'react-native'
import { renderHook, act } from '@testing-library/react-native'
import { useTBPair } from '@/hooks/useTBPair'
import * as pairExchange from '@/services/pair-exchange'
import enCommon from '@/locales/en/common.json'

jest.mock('@/services/pair-exchange', () => {
  const actual = jest.requireActual<typeof import('@/services/pair-exchange')>(
    '@/services/pair-exchange',
  )
  return {
    ...actual,
    exchangeToken: jest.fn(),
  }
})

jest.mock('@/services/pair-device-name', () => ({
  defaultPairDeviceName: () => 'Test Phone',
}))

const exchangeToken = pairExchange.exchangeToken as jest.MockedFunction<
  typeof pairExchange.exchangeToken
>

// React Native declares `__DEV__` as a bare `const`, not a property of
// globalThis, so it is neither assignable nor reachable via `global.__DEV__`.
// This alias is the narrowest way to flip it for the prod-path tests.
const globalWithDev = global as typeof global & { __DEV__: boolean }

describe('useTBPair (prod path)', () => {
  const prevDev = globalWithDev.__DEV__

  beforeEach(() => {
    jest.useFakeTimers()
    globalWithDev.__DEV__ = false
    exchangeToken.mockReset()
    global.fetch = jest.fn()
  })

  afterEach(() => {
    jest.useRealTimers()
    globalWithDev.__DEV__ = prevDev
  })

  it('exchanges a pt_ pair token then returns the sealed api key', async () => {
    exchangeToken.mockResolvedValue({
      url: 'https://example.test',
      apiKey: 'tb_sealed_key',
      // Deliberately different from `url`: the hook must forward both without
      // confusing one for the other.
      publicUrl: 'https://tunnel.example.test',
      relayUrl: null,
      machineName: null,
      deviceId: 'dev-1',
      deviceToken: 'dt_1',
      capabilities: ['history:read', 'session:control'],
      serverPublicKey: null,
      e2eeRequired: false,
    })

    const onSuccess = jest.fn()
    const { result } = await renderHook(() => useTBPair())

    await act(() => {
      result.current.pair({
        url: 'https://example.test',
        token: 'pt_abcdef',
        onSuccess,
      })
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(exchangeToken).toHaveBeenCalledWith({
      url: 'https://example.test',
      token: 'pt_abcdef',
      deviceName: 'Test Phone',
      readOnly: false,
    })
    expect(global.fetch).not.toHaveBeenCalled()

    await act(() => {
      jest.advanceTimersByTime(2400)
    })

    expect(onSuccess).toHaveBeenCalledWith({
      url: 'https://example.test',
      apiKey: 'tb_sealed_key',
      label: undefined,
      deviceId: 'dev-1',
      deviceToken: 'dt_1',
      capabilities: ['history:read', 'session:control'],
      publicUrl: 'https://tunnel.example.test',
      serverPublicKey: undefined,
      requireEncryption: false,
    })
    expect(result.current.phase).toBe('ok')
  })

  it('parses a threadbase:// URI and exchanges its embedded token', async () => {
    exchangeToken.mockResolvedValue({
      url: 'https://from-uri.test',
      apiKey: 'tb_from_uri',
      publicUrl: 'https://tunnel.from-uri.test',
      relayUrl: null,
      machineName: null,
      deviceId: null,
      deviceToken: null,
      capabilities: null,
      serverPublicKey: null,
      e2eeRequired: false,
    })

    const onSuccess = jest.fn()
    const { result } = await renderHook(() => useTBPair())
    const uri =
      'threadbase://pair?url=https%3A%2F%2Ffrom-uri.test&token=pt_uri_tok'

    await act(() => {
      result.current.pair({ url: '', token: uri, onSuccess })
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(exchangeToken).toHaveBeenCalledWith({
      url: 'https://from-uri.test',
      token: 'pt_uri_tok',
      deviceName: 'Test Phone',
      readOnly: false,
    })

    await act(() => {
      jest.advanceTimersByTime(2400)
    })

    expect(onSuccess).toHaveBeenCalledWith({
      url: 'https://from-uri.test',
      apiKey: 'tb_from_uri',
      label: undefined,
      deviceId: undefined,
      deviceToken: undefined,
      capabilities: undefined,
      publicUrl: 'https://tunnel.from-uri.test',
      serverPublicKey: undefined,
      requireEncryption: false,
    })
  })

  it('Bearer-checks long-lived API keys via /api/profiles', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ([]),
    })

    const onSuccess = jest.fn()
    const { result } = await renderHook(() => useTBPair())

    await act(() => {
      result.current.pair({
        url: 'https://example.test',
        token: 'tb_df11da2b8b037fd61d82349d182a87b6',
        onSuccess,
      })
    })

    await act(async () => {
      await Promise.resolve()
    })

    expect(exchangeToken).not.toHaveBeenCalled()
    expect(global.fetch).toHaveBeenCalledWith(
      'https://example.test/api/profiles',
      expect.objectContaining({
        headers: {
          Authorization: 'Bearer tb_df11da2b8b037fd61d82349d182a87b6',
        },
      }),
    )

    await act(() => {
      jest.advanceTimersByTime(2400)
    })

    expect(onSuccess).toHaveBeenCalledWith({
      url: 'https://example.test',
      apiKey: 'tb_df11da2b8b037fd61d82349d182a87b6',
    })
  })

  it('surfaces the pair.json expired sentence for an expired paste link', async () => {
    const { result } = await renderHook(() => useTBPair())
    const uri = 'threadbase://pair?url=https%3A%2F%2Fexample.test&token=pt_x&exp=1'

    await act(() => {
      result.current.pair({ url: '', token: uri })
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(exchangeToken).not.toHaveBeenCalled()
    expect(result.current.phase).toBe('err')
    expect(result.current.error).toBe(
      'This pair QR has expired. Run tb-streamer pair on your server again.',
    )
  })

  it('surfaces the pair.json token sentence when the exchange rejects the token', async () => {
    exchangeToken.mockRejectedValue(new pairExchange.PairExchangeError('token', 'Pair token rejected'))
    const { result } = await renderHook(() => useTBPair())

    await act(() => {
      result.current.pair({ url: 'https://example.test', token: 'pt_used' })
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(result.current.phase).toBe('err')
    expect(result.current.error).toBe(
      'Pair token rejected — generate a fresh QR on your server.',
    )
  })
})

// ── The pasted URI's server key reaches the exchange (#698 item 1) ───────────
//
// The paste path is the third pairing surface and the one with no camera: the
// user copies a `threadbase://` URI from the streamer's terminal output. Its
// `spk` selects the encrypted path exactly as the scanned one does, and until
// now no test asserted the hook forwards it. The existing `:99` case above
// passes a URI with no `spk` and asserts a call shape that omits the property,
// which an absent value satisfies either way — so it cannot see a deletion.
describe('useTBPair — the pasted URI server key', () => {
  const SPK = 'C'.repeat(43)
  const prevDev = globalWithDev.__DEV__

  beforeEach(() => {
    jest.useFakeTimers()
    globalWithDev.__DEV__ = false
    exchangeToken.mockReset()
    global.fetch = jest.fn()
  })

  afterEach(() => {
    jest.useRealTimers()
    globalWithDev.__DEV__ = prevDev
  })

  it('forwards the pasted server key and reports the pairing as encrypted', async () => {
    exchangeToken.mockResolvedValue({
      url: 'https://from-uri.test',
      apiKey: 'dt_pasted',
      publicUrl: null,
      relayUrl: null,
      machineName: 'Studio Mac',
      deviceId: 'device-2',
      deviceToken: 'dt_pasted',
      capabilities: ['history:read'],
      serverPublicKey: SPK,
      e2eeRequired: true,
    })

    const onSuccess = jest.fn()
    const { result } = await renderHook(() => useTBPair())

    await act(() => {
      result.current.pair({
        url: '',
        token: `threadbase://pair?url=https%3A%2F%2Ffrom-uri.test&token=pt_uri_tok&spk=${SPK}&v=1`,
        onSuccess,
      })
    })
    await act(async () => {
      await Promise.resolve()
    })

    // The value, not just the call: a paste that pairs in plaintext looks like
    // success from here, which is why this asserts the property explicitly.
    expect(exchangeToken).toHaveBeenCalledWith({
      url: 'https://from-uri.test',
      token: 'pt_uri_tok',
      deviceName: 'Test Phone',
      readOnly: false,
      serverPublicKey: SPK,
    })

    await act(() => {
      jest.advanceTimersByTime(2400)
    })

    // And the far end: the pin and the proved key have to survive the hook's
    // own mapping, or the server record is added unpinned.
    expect(onSuccess).toHaveBeenCalledWith(
      expect.objectContaining({ serverPublicKey: SPK, requireEncryption: true }),
    )
  })

  it('fails a pasted URI whose server key is malformed, without exchanging', async () => {
    const onSuccess = jest.fn()
    const { result } = await renderHook(() => useTBPair())

    await act(() => {
      result.current.pair({
        url: '',
        token: `threadbase://pair?url=https%3A%2F%2Ffrom-uri.test&token=pt_uri_tok&spk=${'C'.repeat(42)}`,
        onSuccess,
      })
    })
    await act(async () => {
      await Promise.resolve()
    })

    expect(exchangeToken).not.toHaveBeenCalled()
    expect(onSuccess).not.toHaveBeenCalled()
    expect(result.current.phase).toBe('err')
  })
})

describe('useTBPair — connection problems in a browser', () => {
  const prevDev = globalWithDev.__DEV__
  const location = Object.getOwnPropertyDescriptor(window, 'location')
  const PAIR_LINK = 'threadbase://pair?url=http%3A%2F%2F192.168.1.5%3A8766&token=pt_x'
  let platform: jest.ReplaceProperty<typeof Platform.OS>

  beforeEach(() => {
    globalWithDev.__DEV__ = false
    exchangeToken.mockReset()
    global.fetch = jest.fn()
    platform = jest.replaceProperty(Platform, 'OS', 'web')
    Object.defineProperty(window, 'location', { value: { protocol: 'https:' }, configurable: true })
  })

  afterEach(() => {
    globalWithDev.__DEV__ = prevDev
    platform.restore()
    if (location) Object.defineProperty(window, 'location', location)
    else Reflect.deleteProperty(window, 'location')
  })

  async function errorFor(url: string, token: string) {
    const { result } = await renderHook(() => useTBPair())
    await act(async () => {
      result.current.pair({ url, token })
    })
    expect(result.current.phase).toBe('err')
    return result.current.error
  }

  it('says a typed address could not be reached', async () => {
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    expect(await errorFor('https://example.test', 'tb_key')).toMatch(
      /^This browser couldn't reach your streamer\./,
    )
  })

  it('says a typed http address must be https, for a key and for a token', async () => {
    expect(await errorFor('http://192.168.1.5:8766', 'tb_key')).toMatch(/^This page can only reach/)

    exchangeToken.mockRejectedValue(
      new pairExchange.PairExchangeError('cleartext', 'refused', '192.168.1.5'),
    )
    expect(await errorFor('http://192.168.1.5:8766', 'pt_x')).toMatch(/^This page can only reach/)
  })

  it('names the local address a pasted link points to', async () => {
    exchangeToken.mockRejectedValue(
      new pairExchange.PairExchangeError('cleartext', 'refused', '192.168.1.5'),
    )
    expect(await errorFor('', PAIR_LINK)).toMatch(/^This link points to \u2066192\.168\.1\.5\u2069/)
  })

  it('keeps the rejected-key sentence', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 401 })
    expect(await errorFor('https://example.test', 'tb_wrong')).toBe(
      enCommon.error.authKeyRejectedOnConnect,
    )
  })

  describe('when a typed address never answers', () => {
    beforeEach(() => {
      jest.useFakeTimers()
      global.fetch = jest.fn(
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')))
          }),
      )
    })

    afterEach(() => {
      jest.useRealTimers()
    })

    async function phaseAfter(ms: number) {
      const { result } = await renderHook(() => useTBPair())
      await act(async () => {
        result.current.pair({ url: 'https://example.test', token: 'tb_key' })
      })
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ms)
      })
      return result.current
    }

    it('keeps trying for 15 seconds', async () => {
      expect((await phaseAfter(14_900)).phase).not.toBe('err')
    })

    it('then says it could not be reached', async () => {
      const { phase, error } = await phaseAfter(15_000)
      expect(phase).toBe('err')
      expect(error).toMatch(/^This browser couldn't reach your streamer\./)
    })

    it('sets no limit outside the web', async () => {
      platform.restore()
      platform = jest.replaceProperty(Platform, 'OS', 'ios')
      expect((await phaseAfter(60_000)).phase).not.toBe('err')
    })
  })

  it('keeps the app sentences outside the web', async () => {
    platform.restore()
    platform = jest.replaceProperty(Platform, 'OS', 'ios')
    expect(await errorFor('http://example.test', 'tb_key')).toBe('Pairing failed.')
    global.fetch = jest.fn().mockRejectedValue(new TypeError('Network request failed'))
    expect(await errorFor('https://example.test', 'tb_key')).toBe(
      'Could not reach that server. Check that the streamer is running and your phone is on the same network.',
    )
  })
})
