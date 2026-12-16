import React from 'react'
import { Platform, StyleSheet } from 'react-native'
import { render, fireEvent, waitFor } from '@testing-library/react-native'
import * as Clipboard from 'expo-clipboard'
import { ServerFormFields, splitUrl } from '@/components/servers/ServerFormFields'
import i18n from '@/test-utils/i18n-setup'

const getStringAsync = Clipboard.getStringAsync as jest.Mock

async function renderFields(overrides: Partial<React.ComponentProps<typeof ServerFormFields>> = {}) {
  const onProtocolChange = jest.fn()
  const onUrlHostChange = jest.fn()
  const onApiKeyChange = jest.fn()
  const utils = await render(
    <ServerFormFields
      protocol="http"
      onProtocolChange={onProtocolChange}
      urlHost="old-host:1234"
      onUrlHostChange={onUrlHostChange}
      apiKey="old-key"
      onApiKeyChange={onApiKeyChange}
      urlInputTestID="url-input"
      keyInputTestID="key-input"
      {...overrides}
    />
  )
  return { ...utils, onProtocolChange, onUrlHostChange, onApiKeyChange }
}

describe('ServerFormFields', () => {
  beforeEach(() => {
    getStringAsync.mockReset().mockResolvedValue('')
  })

  afterEach(async () => {
    await i18n.changeLanguage('en')
  })

  describe('paste URL', () => {
    it('clears the field first, then pastes the clipboard value', async () => {
      getStringAsync.mockResolvedValue('https://my-server:9099/')
      const { getByTestId, onUrlHostChange, onProtocolChange } = await renderFields()

      await fireEvent.press(getByTestId('server-form-paste-url'))

      await waitFor(() => expect(onUrlHostChange).toHaveBeenCalledWith('my-server:9099'))
      expect(onUrlHostChange.mock.calls[0][0]).toBe('')
      expect(onProtocolChange).toHaveBeenCalledWith('https')
    })

    it('leaves the field cleared when the clipboard is empty', async () => {
      const { getByTestId, onUrlHostChange, onProtocolChange } = await renderFields()

      await fireEvent.press(getByTestId('server-form-paste-url'))

      await waitFor(() => expect(getStringAsync).toHaveBeenCalled())
      expect(onUrlHostChange).toHaveBeenCalledTimes(1)
      expect(onUrlHostChange).toHaveBeenCalledWith('')
      expect(onProtocolChange).not.toHaveBeenCalled()
    })
  })

  describe('paste URL without a scheme', () => {
    const originalOS = Platform.OS

    afterEach(() => {
      Platform.OS = originalOS
    })

    it('keeps the chosen protocol on web', async () => {
      Platform.OS = 'web'
      getStringAsync.mockResolvedValue('my-server.test/')
      const { getByTestId, onUrlHostChange, onProtocolChange } = await renderFields({ protocol: 'https' })

      await fireEvent.press(getByTestId('server-form-paste-url'))

      await waitFor(() => expect(onUrlHostChange).toHaveBeenCalledWith('my-server.test'))
      expect(onProtocolChange).not.toHaveBeenCalled()
    })

    it.each(['http', 'https'] as const)('takes %s from a full address on web', async (scheme) => {
      Platform.OS = 'web'
      getStringAsync.mockResolvedValue(`${scheme}://my-server.test`)
      const { getByTestId, onProtocolChange } = await renderFields()

      await fireEvent.press(getByTestId('server-form-paste-url'))

      await waitFor(() => expect(onProtocolChange).toHaveBeenCalledWith(scheme))
    })

    it('falls back to http on a phone', async () => {
      getStringAsync.mockResolvedValue('my-server.test')
      const { getByTestId, onProtocolChange } = await renderFields({ protocol: 'https' })

      await fireEvent.press(getByTestId('server-form-paste-url'))

      await waitFor(() => expect(onProtocolChange).toHaveBeenCalledWith('http'))
    })
  })

  describe('paste API key', () => {
    it('clears the field first, then pastes the trimmed clipboard value', async () => {
      getStringAsync.mockResolvedValue('  secret-token  ')
      const { getByTestId, onApiKeyChange } = await renderFields()

      await fireEvent.press(getByTestId('server-form-paste-key'))

      await waitFor(() => expect(onApiKeyChange).toHaveBeenCalledWith('secret-token'))
      expect(onApiKeyChange.mock.calls[0][0]).toBe('')
    })

    it('leaves the field cleared when the clipboard is empty', async () => {
      const { getByTestId, onApiKeyChange } = await renderFields()

      await fireEvent.press(getByTestId('server-form-paste-key'))

      await waitFor(() => expect(getStringAsync).toHaveBeenCalled())
      expect(onApiKeyChange).toHaveBeenCalledTimes(1)
      expect(onApiKeyChange).toHaveBeenCalledWith('')
    })
  })

  it('auto-splits a full URL typed into the host field', async () => {
    const { getByTestId, onUrlHostChange, onProtocolChange } = await renderFields()

    await fireEvent.changeText(getByTestId('url-input'), 'http://localhost:7071')

    expect(onProtocolChange).toHaveBeenCalledWith('http')
    expect(onUrlHostChange).toHaveBeenCalledWith('localhost:7071')
  })

  it('hides the label field when onLabelChange is not provided', async () => {
    const { queryByText } = await renderFields()
    expect(queryByText('Label (optional)')).toBeNull()
  })

  it('shows the label field when onLabelChange is provided', async () => {
    const { getByText } = await renderFields({ onLabelChange: jest.fn() })
    expect(getByText('Label (optional)')).toBeTruthy()
  })

  it('keeps translated labels in the locale direction and URL/API-key fields LTR', async () => {
    await i18n.changeLanguage('he')
    const { getByText, getByTestId } = await renderFields({
      onLabelChange: jest.fn(),
      label: 'Work Mac',
    })

    expect(StyleSheet.flatten(getByText('תווית (אופציונלי)').props.style)).toEqual(
      expect.objectContaining({ direction: 'rtl', writingDirection: 'rtl', textAlign: 'auto' }),
    )
    expect(StyleSheet.flatten(getByTestId('url-input').props.style)).toEqual(
      expect.objectContaining({ direction: 'ltr', writingDirection: 'ltr' }),
    )
    expect(StyleSheet.flatten(getByTestId('key-input').props.style)).toEqual(
      expect.objectContaining({ direction: 'ltr', writingDirection: 'ltr' }),
    )
  })

  describe('API key AutoFill opt-out (#977)', () => {
    const originalOS = Platform.OS

    afterEach(() => {
      Platform.OS = originalOS
    })

    it('opts the key field out of the iOS Save Password prompt, masked or revealed', async () => {
      Platform.OS = 'ios'
      const { getByTestId } = await renderFields()

      expect(getByTestId('key-input').props.textContentType).toBe('oneTimeCode')
      expect(getByTestId('key-input').props.secureTextEntry).toBe(true)

      await fireEvent.press(getByTestId('server-form-toggle-api-key'))

      expect(getByTestId('key-input').props.textContentType).toBe('oneTimeCode')
      expect(getByTestId('key-input').props.secureTextEntry).toBe(false)
    })

    it('opts the key field out of Android autofill', async () => {
      Platform.OS = 'android'
      const { getByTestId } = await renderFields()

      expect(getByTestId('key-input').props.autoComplete).toBe('off')
      expect(getByTestId('key-input').props.importantForAutofill).toBe('no')
    })
  })
})

describe('splitUrl', () => {
  it('splits https URLs and strips trailing slashes', async () => {
    expect(splitUrl('https://host:1/')).toEqual({ protocol: 'https', host: 'host:1' })
  })

  it('defaults to http for bare hosts', async () => {
    expect(splitUrl('host:1')).toEqual({ protocol: 'http', host: 'host:1' })
  })
})
