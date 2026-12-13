import React from 'react'
import { Linking, Platform, StyleSheet } from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import i18n from '@/test-utils/i18n-setup'
import { OnboardingNavigator } from '@/components/onboarding/OnboardingNavigator.web'
import { PDI, LRI, isolateLtr } from '@/components/pair/ltr-isolate'
import { ONBOARDING_RESUME_KEY } from '@/lib/onboarding-resume'
import * as pairExchange from '@/services/pair-exchange'
import { useSettingsStore } from '@/stores/settings'
import enOnboarding from '@/locales/en/onboarding.json'
import enPair from '@/locales/en/pair.json'
import heOnboarding from '@/locales/he/onboarding.json'

const mockAddServer = jest.fn()
const mockIsAdded = jest.fn()
const mockWrappedKey = jest.fn()

jest.mock('@/stores/servers', () => ({
  useServersStore: <T,>(selector: (state: { addServer: jest.Mock }) => T) =>
    selector({ addServer: mockAddServer }),
  isServerUrlAlreadyAdded: (url: string) => mockIsAdded(url),
}))

jest.mock('@/hooks/useWrappedKeyWarning', () => ({
  useWrappedKeyWarning: () => mockWrappedKey(),
}))

jest.mock('@/services/pair-device-name', () => ({ defaultPairDeviceName: () => 'Test browser' }))

jest.mock('@/services/pair-exchange', () => ({
  ...jest.requireActual<typeof import('@/services/pair-exchange')>('@/services/pair-exchange'),
  exchangeToken: jest.fn(),
}))

const exchangeToken = jest.mocked(pairExchange.exchangeToken)
const globalWithDev = global as typeof global & { __DEV__: boolean }

const LINK = 'threadbase://pair?url=https%3A%2F%2Fa.test&token=pt_abcdef'
const LAN_LINK = 'threadbase://pair?url=http%3A%2F%2F192.168.1.20%3A8766&token=pt_abcdef'

const EXCHANGED: pairExchange.ExchangeResult = {
  url: 'https://a.test',
  apiKey: 'tb_key',
  publicUrl: 'https://a.test',
  relayUrl: null,
  machineName: 'studio',
  deviceId: 'dev-1',
  deviceToken: 'dt_1',
  capabilities: ['history:read'],
  serverPublicKey: null,
  e2eeRequired: false,
}

function visibleText(): string {
  return JSON.stringify(screen.toJSON())
}

describe('OnboardingNavigator on web', () => {
  const prevDev = globalWithDev.__DEV__
  const location = Object.getOwnPropertyDescriptor(window, 'location')
  let platform: ReturnType<typeof jest.replaceProperty<typeof Platform, 'OS'>>
  let openURL: jest.SpyInstance

  beforeEach(async () => {
    jest.useFakeTimers()
    globalWithDev.__DEV__ = false
    platform = jest.replaceProperty(Platform, 'OS', 'web')
    Object.defineProperty(window, 'location', {
      value: { protocol: 'https:', origin: 'https://other.test' },
      configurable: true,
    })
    openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined)
    mockAddServer.mockReset().mockResolvedValue('server-1')
    mockIsAdded.mockReset().mockReturnValue(false)
    mockWrappedKey.mockReset().mockReturnValue(false)
    exchangeToken.mockReset().mockResolvedValue(EXCHANGED)
    global.fetch = jest.fn()
    useSettingsStore.setState({ locale: 'en' })
    await i18n.changeLanguage('en')
  })

  afterEach(() => {
    openURL.mockRestore()
    platform.restore()
    if (location) Object.defineProperty(window, 'location', location)
    else Reflect.deleteProperty(window, 'location')
    globalWithDev.__DEV__ = prevDev
    jest.useRealTimers()
  })

  async function openConnect(mode?: 'review') {
    const onDone = jest.fn()
    await render(<OnboardingNavigator onDone={onDone} mode={mode} />)
    await fireEvent.press(screen.getByTestId('onboarding-web-yes'))
    return onDone
  }

  async function settle(ms = 2400) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms)
    })
  }

  async function connectWithLink(link = LINK) {
    await fireEvent.changeText(screen.getByTestId('onboarding-connect-link-input'), link)
    await fireEvent.press(screen.getByTestId('onboarding-connect-handshake-cta'))
    await settle()
  }

  async function fillAddress(host: string, token: string) {
    await fireEvent.press(screen.getByTestId('onboarding-web-swap'))
    await fireEvent.changeText(screen.getByTestId('onboarding-connect-url-input'), host)
    await fireEvent.changeText(screen.getByTestId('onboarding-connect-token-input'), token)
    await fireEvent.press(screen.getByTestId('onboarding-connect-handshake-cta'))
  }

  describe('the question', () => {
    it('asks one thing and leaves out the phone steps', async () => {
      await render(<OnboardingNavigator onDone={jest.fn()} />)

      for (const copy of [
        enOnboarding.web.ask.title,
        enOnboarding.web.ask.yes,
        enOnboarding.web.ask.notYet,
        enOnboarding.web.ask.footer,
      ]) {
        expect(screen.getByText(copy)).toBeTruthy()
      }
      for (const id of [
        'onboarding-language-cta',
        'onboarding-connect-qr-card',
        'onboarding-web-close',
        'onboarding-connect-link-input',
      ]) {
        expect(screen.queryByTestId(id)).toBeNull()
      }
      expect(screen.queryByText(enOnboarding.shell.pairLater)).toBeNull()
    })

    it('forgets a stored resume step, which would send a paired visitor back here', async () => {
      await render(<OnboardingNavigator onDone={jest.fn()} />)
      expect(AsyncStorage.removeItem).toHaveBeenCalledWith(ONBOARDING_RESUME_KEY)
    })

    it.each([
      ['en', 'https://threadbase.sh/betas'],
      ['he', 'https://threadbase.sh/he/betas'],
    ] as const)('opens the setup page in the visitor’s language (%s)', async (code, url) => {
      await render(<OnboardingNavigator onDone={jest.fn()} />)
      await fireEvent.press(screen.getByTestId(`onboarding-language-option-${code}`))
      await fireEvent.press(screen.getByTestId('onboarding-web-not-yet'))
      expect(openURL).toHaveBeenCalledWith(url)
    })

    it('changes language in place and keeps commands left to right', async () => {
      await openConnect()
      await fireEvent.press(screen.getByTestId('onboarding-language-option-he'))

      expect(useSettingsStore.getState().locale).toBe('he')
      expect(screen.getByTestId('onboarding-language-option-he')).toBeChecked()
      expect(screen.getByTestId('onboarding-language-option-en')).not.toBeChecked()
      expect(screen.getByText(heOnboarding.web.connect.title)).toBeTruthy()

      const command = screen.getByText('tb-streamer service restart')
      const siblings = command.parent?.children ?? []
      const at = siblings.indexOf(command)
      expect([siblings[at - 1], siblings[at + 1]]).toEqual([LRI, PDI])
    })

    it('selects a language with the space bar', async () => {
      await render(<OnboardingNavigator onDone={jest.fn()} />)
      const preventDefault = jest.fn()
      await fireEvent(screen.getByTestId('onboarding-language-option-ru'), 'keyDown', {
        nativeEvent: { key: ' ' },
        preventDefault,
      })
      expect(useSettingsStore.getState().locale).toBe('ru')
      expect(preventDefault).toHaveBeenCalled()
    })
  })

  describe('the connect step', () => {
    it('goes there and back', async () => {
      await openConnect()
      expect(screen.getByTestId('onboarding-web-title-connect')).toBeTruthy()
      await fireEvent.press(screen.getByTestId('onboarding-web-back'))
      expect(screen.getByTestId('onboarding-web-title-ask')).toBeTruthy()
    })

    it('lists the three requirements before the link field, with copyable commands', async () => {
      await openConnect()
      const text = visibleText()
      const order = [
        'https://',
        'public_url',
        'browser_cors: https://other.test',
        'onboarding-connect-link-input',
      ].map((part) => text.indexOf(part))
      expect(order).not.toContain(-1)
      expect(order).toEqual([...order].sort((a, b) => a - b))

      const line = screen.getByText('browser_cors: https://other.test')
      expect(line.children).toEqual(['browser_cors: https://other.test'])
      expect(StyleSheet.flatten(line.props.style)).toMatchObject({ userSelect: 'all' })
    })

    it('opens the setup guide', async () => {
      await openConnect()
      await fireEvent.press(screen.getByTestId('onboarding-web-setup-guide'))
      expect(openURL).toHaveBeenCalledWith(expect.stringMatching(/web-app-access\.md$/))
    })

    it('refuses a link to a local http address as soon as it is pasted', async () => {
      await openConnect()
      await fireEvent.changeText(screen.getByTestId('onboarding-connect-link-input'), LAN_LINK)

      expect(screen.getByTestId('onboarding-connect-error')).toHaveTextContent(/192\.168\.1\.20/)
      await fireEvent.press(screen.getByTestId('onboarding-connect-handshake-cta'))
      await fireEvent(screen.getByTestId('onboarding-connect-link-input'), 'submitEditing')
      await settle()
      expect(exchangeToken).not.toHaveBeenCalled()
      expect(global.fetch).not.toHaveBeenCalled()
    })

    it('says when the pasted text is not a pairing link', async () => {
      await openConnect()
      await connectWithLink('pt_abcdefgh')
      expect(screen.getByTestId('onboarding-connect-error')).toHaveTextContent(
        enPair.scanner.errors.web.notPairLink.replace('{{command}}', isolateLtr('tb-streamer pair')),
      )
      expect(exchangeToken).not.toHaveBeenCalled()
    })

    it('waits for Connect before judging a half-typed link, then clears on the next edit', async () => {
      await openConnect()
      const field = () => screen.getByTestId('onboarding-connect-link-input')
      await fireEvent.changeText(field(), 'threadbase://pair?url=')
      expect(screen.queryByTestId('onboarding-connect-error')).toBeNull()
      await fireEvent.press(screen.getByTestId('onboarding-connect-handshake-cta'))
      expect(screen.getByTestId('onboarding-connect-error')).toBeTruthy()
      await fireEvent.changeText(field(), 'threadbase://pair?url=h')
      expect(screen.queryByTestId('onboarding-connect-error')).toBeNull()
    })

    it('pairs once when Enter is pressed twice', async () => {
      exchangeToken.mockReturnValue(new Promise(() => undefined))
      await openConnect()
      const field = screen.getByTestId('onboarding-connect-link-input')
      await fireEvent.changeText(field, LINK)
      const submit: () => void = field.props.onSubmitEditing
      await act(async () => submit())
      const submitAgain: () => void = screen.getByTestId('onboarding-connect-link-input').props
        .onSubmitEditing
      await act(async () => submitAgain())
      expect(exchangeToken).toHaveBeenCalledTimes(1)
      expect(screen.getByText(enOnboarding.connect.connectBusy)).toBeTruthy()
    })

    it('saves nothing until the identity check is accepted', async () => {
      await openConnect()
      await connectWithLink()
      expect(screen.getByTestId('pair-confirm-screen')).toBeTruthy()
      expect(mockAddServer).not.toHaveBeenCalled()

      await fireEvent.press(screen.getByTestId('pair-confirm-add-btn'))
      expect(mockAddServer).toHaveBeenCalledWith(
        'https://a.test',
        'tb_key',
        'studio',
        expect.objectContaining({ deviceId: 'dev-1', deviceToken: 'dt_1' }),
      )
    })

    it('connects with Enter, and saves nothing when the identity check is refused', async () => {
      await openConnect()
      await fireEvent.changeText(screen.getByTestId('onboarding-connect-link-input'), LINK)
      await fireEvent(screen.getByTestId('onboarding-connect-link-input'), 'submitEditing')
      await settle()
      await fireEvent.press(screen.getByTestId('pair-confirm-cancel-btn'))

      expect(mockAddServer).not.toHaveBeenCalled()
      expect(screen.getByTestId('onboarding-connect-link-input').props.value).toBe(LINK)
      expect(screen.getByTestId('onboarding-connect-handshake-cta')).toBeEnabled()
    })

    it('keeps the server key and the encryption requirement', async () => {
      exchangeToken.mockResolvedValue({
        ...EXCHANGED,
        serverPublicKey: 'server-key',
        e2eeRequired: true,
      })
      await openConnect()
      await connectWithLink()
      await fireEvent.press(screen.getByTestId('pair-confirm-add-btn'))
      expect(mockAddServer.mock.calls[0][3]).toMatchObject({
        serverPublicKey: 'server-key',
        requireEncryption: true,
      })
    })

    it.each([true, false])('warns about a weaker key only when needed (%s)', async (wrapped) => {
      mockWrappedKey.mockReturnValue(wrapped)
      await openConnect()
      expect(screen.queryAllByTestId('wrapped-key-warning')).toHaveLength(wrapped ? 1 : 0)
      await fireEvent.press(screen.getByTestId('onboarding-web-swap'))
      expect(screen.queryAllByTestId('wrapped-key-warning')).toHaveLength(wrapped ? 1 : 0)
    })

    it('shows a failure and keeps the link, then clears the message on the next edit', async () => {
      exchangeToken.mockRejectedValue(new pairExchange.PairExchangeError('token', 'used'))
      await openConnect()
      await connectWithLink()
      expect(screen.getByTestId('onboarding-connect-error')).toHaveTextContent(/already used/)
      expect(screen.getByTestId('onboarding-connect-link-input').props.value).toBe(LINK)

      await fireEvent.changeText(screen.getByTestId('onboarding-connect-link-input'), `${LINK}x`)
      expect(screen.queryByTestId('onboarding-connect-error')).toBeNull()
    })

    it('refuses an address that is already saved', async () => {
      mockIsAdded.mockReturnValue(true)
      await openConnect()
      await connectWithLink()
      expect(mockIsAdded).toHaveBeenCalledWith('https://a.test')
      expect(screen.getByTestId('onboarding-connect-error')).toHaveTextContent(
        enPair.scanner.errors.alreadyAdded,
      )
      expect(exchangeToken).not.toHaveBeenCalled()
    })

    it('says so when the server was added in the meantime', async () => {
      mockAddServer.mockResolvedValue({ error: 'duplicate' })
      const onDone = await openConnect('review')
      await connectWithLink()
      await fireEvent.press(screen.getByTestId('pair-confirm-add-btn'))
      expect(screen.getByTestId('onboarding-connect-error')).toHaveTextContent(
        enPair.scanner.errors.alreadyAdded,
      )
      expect(onDone).not.toHaveBeenCalled()
    })

    it('says so when saving fails, and lets the visitor try again', async () => {
      mockAddServer.mockRejectedValue(new Error('storage is full'))
      const onDone = await openConnect('review')
      await connectWithLink()
      await fireEvent.press(screen.getByTestId('pair-confirm-add-btn'))
      expect(screen.getByTestId('onboarding-connect-error')).toBeTruthy()
      expect(screen.getByTestId('onboarding-connect-handshake-cta')).toBeEnabled()
      expect(onDone).not.toHaveBeenCalled()
    })
  })

  describe('a typed address', () => {
    it('starts at https and saves the address with its token', async () => {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
      await openConnect()
      await fillAddress('b.test', 'tb_long_key')
      await settle()
      expect(screen.getByTestId('pair-confirm-url')).toHaveTextContent(/https:\/\/b\.test/)
      await fireEvent.press(screen.getByTestId('pair-confirm-add-btn'))
      expect(mockAddServer.mock.calls[0].slice(0, 2)).toEqual(['https://b.test', 'tb_long_key'])
    })

    it('needs both an address and a token', async () => {
      await openConnect()
      const connect = () => screen.getByTestId('onboarding-connect-handshake-cta')
      expect(connect()).toBeDisabled()
      await fillAddress('', 'tb_long_key')
      expect(connect()).toBeDisabled()
      await fireEvent.changeText(screen.getByTestId('onboarding-connect-url-input'), 'b.test')
      expect(connect()).toBeEnabled()
      await fireEvent.changeText(screen.getByTestId('onboarding-connect-token-input'), '')
      expect(connect()).toBeDisabled()
    })

    it('accepts a whole pairing link in the token field', async () => {
      await openConnect()
      await fillAddress('', LINK)
      await settle()
      expect(exchangeToken).toHaveBeenCalledTimes(1)
    })

    it('refuses an address that is not a server address', async () => {
      await openConnect()
      await fillAddress('not a host', 'tb_long_key')
      expect(screen.getByTestId('onboarding-connect-error')).toHaveTextContent(
        enOnboarding.connect.invalidUrl,
      )
      expect(global.fetch).not.toHaveBeenCalled()
    })
  })

  describe('"Restart onboarding"', () => {
    it('closes without pairing', async () => {
      const onDone = jest.fn()
      await render(<OnboardingNavigator onDone={onDone} mode="review" />)
      await fireEvent.press(screen.getByTestId('onboarding-web-close'))
      expect(onDone).toHaveBeenCalledTimes(1)
    })

    it.each([
      ['review', 1],
      [undefined, 0],
    ] as const)('leaves by itself only in review mode (%s)', async (mode, times) => {
      const onDone = await openConnect(mode)
      await connectWithLink()
      await fireEvent.press(screen.getByTestId('pair-confirm-add-btn'))
      expect(mockAddServer).toHaveBeenCalledTimes(1)
      expect(onDone).toHaveBeenCalledTimes(times)
    })
  })
})
