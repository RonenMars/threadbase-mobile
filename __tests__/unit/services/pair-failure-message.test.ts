import { Platform } from 'react-native'
import i18n from '@/test-utils/i18n-setup'
import ar from '@/locales/ar/pair.json'
import en from '@/locales/en/pair.json'
import he from '@/locales/he/pair.json'
import ru from '@/locales/ru/pair.json'
import { PairExchangeError, PairUriError } from '@/services/pair-exchange'
import {
  resolveNotHttpsMessage,
  resolvePairFailureMessage,
  resolveUnreachableMessage,
} from '@/services/pair-failure-message'

const t = i18n.getFixedT('en', 'pair')

const URI_CODES: PairUriError['code'][] = ['invalid', 'expired', 'bad-server-url', 'bad-server-key']
const EXCHANGE_KINDS: PairExchangeError['kind'][] = [
  'token',
  'rate-limited',
  'network',
  'decrypt',
  'server',
  'cleartext',
  'e2ee-handshake',
  'e2ee-malformed',
  'e2ee-version',
  'e2ee-refused',
  'e2ee-web-unsupported',
  'e2ee-web-server-unsupported',
]
const uriError = (code: PairUriError['code']) => new PairUriError(code, 'log line')
const exchangeError = (kind: PairExchangeError['kind']) =>
  new PairExchangeError(kind, 'log line', kind === 'cleartext' ? '192.168.1.5' : undefined)

/** Drops the direction marks around commands and addresses, which no reader sees. */
const visible = (text: string) => text.replace(/[⁦⁩]/g, '')

describe('resolvePairFailureMessage', () => {
  it('maps URI failures onto scanner.errors.uri', () => {
    expect(resolvePairFailureMessage(new PairUriError('expired', 'Pair QR expired'), t)).toBe(
      'This pair QR has expired. Run tb-streamer pair on your server again.',
    )
    expect(resolvePairFailureMessage(new PairUriError('invalid', 'Not a URL'), t)).toBe(
      "That QR doesn't look like a Threadbase pair code.",
    )
  })

  it('maps exchange failures onto scanner.errors.exchange', () => {
    expect(
      resolvePairFailureMessage(new PairExchangeError('e2ee-version', 'failed'), t),
    ).toBe(
      'This server encrypts pairing in a version this app does not speak. Update the app and the streamer to matching versions.',
    )
  })

  it('falls back to the generic pairing sentence', () => {
    expect(resolvePairFailureMessage(new TypeError('Network request failed'), t)).toBe(
      'Pairing failed.',
    )
  })

  it('keeps the app sentence for every failure outside the web', () => {
    for (const code of URI_CODES) {
      expect(resolvePairFailureMessage(uriError(code), t)).toBe(en.scanner.errors.uri[code])
    }
    for (const kind of EXCHANGE_KINDS) {
      expect(resolvePairFailureMessage(exchangeError(kind), t)).toBe(en.scanner.errors.exchange[kind])
    }
    expect(resolveUnreachableMessage(t)).toBe(en.scanner.errors.exchange.network)
  })
})

describe('resolvePairFailureMessage on web', () => {
  let platform: jest.ReplaceProperty<typeof Platform.OS>
  beforeEach(() => {
    platform = jest.replaceProperty(Platform, 'OS', 'web')
    Object.defineProperty(window, 'location', {
      value: { origin: 'https://other.test' },
      configurable: true,
    })
  })
  afterEach(() => {
    platform.restore()
    Reflect.deleteProperty(window, 'location')
  })

  it.each<[PairUriError['code'], string]>([
    [
      'invalid',
      "That doesn't look like a pairing link. Run tb-streamer pair and paste the whole link it prints.",
    ],
    ['expired', 'This link has expired or was already used. Run tb-streamer pair again and paste the new link.'],
    ['bad-server-url', 'This pairing link is damaged. Run tb-streamer pair again and paste the new link.'],
    ['bad-server-key', 'This pairing link is damaged. Run tb-streamer pair again and paste the new link.'],
  ])('link problem: %s', (code, sentence) => {
    expect(visible(resolvePairFailureMessage(uriError(code), t))).toBe(sentence)
  })

  it.each<[PairExchangeError['kind'], string]>([
    ['token', 'This link has expired or was already used. Run tb-streamer pair again and paste the new link.'],
    [
      'network',
      "This browser couldn't reach your streamer. Usually one of these is the reason: it isn't running, browser_cors doesn't list https://other.test, or a tunnel is asking for a login first.",
    ],
    [
      'cleartext',
      "This link points to 192.168.1.5, which a browser can't use. Set public_url to your https:// address, restart the streamer, and run tb-streamer pair again.",
    ],
    [
      'e2ee-handshake',
      "This browser couldn't verify the streamer's identity. Paste the link again. If this keeps happening, run tb-streamer pair for a new one.",
    ],
    [
      'e2ee-malformed',
      "The streamer didn't finish the encrypted pairing. Run tb-streamer pair again and paste the new link.",
    ],
    [
      'e2ee-refused',
      "The streamer didn't finish the encrypted pairing. Run tb-streamer pair again and paste the new link.",
    ],
  ])('exchange problem: %s', (kind, sentence) => {
    expect(visible(resolvePairFailureMessage(exchangeError(kind), t))).toBe(sentence)
  })

  it.each<PairExchangeError['kind']>([
    'rate-limited',
    'decrypt',
    'server',
    'e2ee-version',
    'e2ee-web-unsupported',
    'e2ee-web-server-unsupported',
  ])('keeps the shared sentence for %s', (kind) => {
    expect(resolvePairFailureMessage(exchangeError(kind), t)).toBe(en.scanner.errors.exchange[kind])
  })

  it('says a typed address must be https', () => {
    expect(visible(resolveNotHttpsMessage(t))).toBe(
      'This page can only reach https:// addresses. Put a tunnel in front of your streamer, such as Cloudflare or Tailscale, and use the address it gives you.',
    )
  })

  it.each([
    ['en', en, /phone/i],
    ['he', he, /טלפון/],
    ['ar', ar, /هاتف/],
    ['ru', ru, /телефон/i],
  ] as const)('never mentions a phone or a QR code in %s', (language, pair, phone) => {
    i18n.addResourceBundle(language, 'pair', pair, true, true)
    const tPair = i18n.getFixedT(language, 'pair')
    const messages = [
      ...URI_CODES.map((code) => resolvePairFailureMessage(uriError(code), tPair)),
      ...EXCHANGE_KINDS.map((kind) => resolvePairFailureMessage(exchangeError(kind), tPair)),
      resolveNotHttpsMessage(tPair),
      resolvePairFailureMessage(new Error('anything'), tPair),
    ]
    for (const message of messages) {
      expect(message).not.toMatch(/QR/)
      expect(message).not.toMatch(phone)
      expect(message).not.toMatch(/\{\{/)
    }
    expect(resolvePairFailureMessage(exchangeError('cleartext'), tPair)).toContain('⁦192.168.1.5⁩')
  })
})
