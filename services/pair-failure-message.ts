import type { TFunction } from 'i18next'
import { Platform } from 'react-native'
import { isolateLtr } from '@/components/pair/ltr-isolate'
import { PairExchangeError, PairUriError } from '@/services/pair-exchange'

function resolveUnknownPairFailure(value: never, t: TFunction<'pair'>): string {
  // Runtime payloads can be ahead of this client even though known local variants are exhaustive.
  void value
  return t('scanner.errors.generic')
}

// Commands, settings and addresses go into the sentence as isolated values, so
// they keep their order inside Hebrew and Arabic text.
const COMMAND = isolateLtr('tb-streamer pair')
const SCHEME = isolateLtr('https://')

/** The streamer did not answer at all. */
export function resolveUnreachableMessage(t: TFunction<'pair'>): string {
  if (Platform.OS !== 'web') return t('scanner.errors.exchange.network')
  return t('scanner.errors.web.unreachable', {
    setting: isolateLtr('browser_cors'),
    origin: isolateLtr('https://app.threadbase.sh'),
  })
}

/** Web only: someone typed an http address that this page cannot call. */
export function resolveNotHttpsMessage(t: TFunction<'pair'>): string {
  return t('scanner.errors.web.notHttps', { scheme: SCHEME })
}

/**
 * The failures a browser explains differently: it has no camera and no phone
 * network, and its link was pasted. Null means the shared sentence fits.
 */
function resolveWebPairFailure(
  err: PairUriError | PairExchangeError,
  t: TFunction<'pair'>,
): string | null {
  switch (err instanceof PairUriError ? err.code : err.kind) {
    case 'invalid':
      return t('scanner.errors.web.notPairLink', { command: COMMAND })
    case 'bad-server-url':
    case 'bad-server-key':
      return t('scanner.errors.web.damagedLink', { command: COMMAND })
    case 'expired':
    case 'token':
      return t('scanner.errors.web.usedLink', { command: COMMAND })
    case 'cleartext':
      return t('scanner.errors.web.localAddress', {
        address: isolateLtr((err instanceof PairExchangeError && err.host) || ''),
        setting: isolateLtr('public_url'),
        scheme: SCHEME,
        command: COMMAND,
      })
    case 'e2ee-handshake':
      return t('scanner.errors.web.identityUnproven', { command: COMMAND })
    case 'e2ee-malformed':
    case 'e2ee-refused':
      return t('scanner.errors.web.pairingUnfinished', { command: COMMAND })
    default:
      return null
  }
}

/** User-facing copy for a pairing failure. Same sentences on scan, deep link, and paste. */
export function resolvePairFailureMessage(err: Error, t: TFunction<'pair'>): string {
  if (Platform.OS === 'web' && (err instanceof PairUriError || err instanceof PairExchangeError)) {
    const webMessage = resolveWebPairFailure(err, t)
    if (webMessage) return webMessage
  }
  // A streamer ahead of this build can send a code this app has never heard of;
  // fall through to the generic sentence rather than showing a raw key.
  if (err instanceof PairUriError) {
    switch (err.code) {
      case 'invalid':
        return t('scanner.errors.uri.invalid')
      case 'expired':
        return t('scanner.errors.uri.expired')
      case 'bad-server-url':
        return t('scanner.errors.uri.bad-server-url')
      case 'bad-server-key':
        return t('scanner.errors.uri.bad-server-key')
      default:
        return resolveUnknownPairFailure(err.code, t)
    }
  }
  if (err instanceof PairExchangeError) {
    switch (err.kind) {
      case 'network':
        return resolveUnreachableMessage(t)
      case 'token':
        return t('scanner.errors.exchange.token')
      case 'rate-limited':
        return t('scanner.errors.exchange.rate-limited')
      case 'decrypt':
        return t('scanner.errors.exchange.decrypt')
      case 'server':
        return t('scanner.errors.exchange.server')
      case 'cleartext':
        return t('scanner.errors.exchange.cleartext')
      case 'e2ee-handshake':
        return t('scanner.errors.exchange.e2ee-handshake')
      case 'e2ee-malformed':
        return t('scanner.errors.exchange.e2ee-malformed')
      case 'e2ee-version':
        return t('scanner.errors.exchange.e2ee-version')
      case 'e2ee-refused':
        return t('scanner.errors.exchange.e2ee-refused')
      case 'e2ee-web-unsupported':
        return t('scanner.errors.exchange.e2ee-web-unsupported')
      case 'e2ee-web-server-unsupported':
        return t('scanner.errors.exchange.e2ee-web-server-unsupported')
      default:
        return resolveUnknownPairFailure(err.kind, t)
    }
  }
  return t('scanner.errors.generic')
}
