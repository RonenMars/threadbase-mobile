import React from 'react'
import { act, cleanup, fireEvent } from '@testing-library/react-native'
import { ServersStatusModal } from '@/components/servers/ServersStatusModal'
import { wsManager } from '@/services/ws-client'
import { useServersStore } from '@/stores/servers'
import { renderWithI18n } from '@/test-utils/render'
import i18n from '@/test-utils/i18n-setup'

// Jest's Modal mock never emits the native dismissal event. Deliver it
// explicitly so the test also checks the interval during the menu fade.
let mockDismiss: (() => void) | undefined
jest.mock('react-native/Libraries/Modal/Modal', () => {
  const React = jest.requireActual('react')
  function Modal({ visible, children, onDismiss }: import('react-native').ModalProps) {
    const shown = React.useRef(false)
    React.useEffect(() => {
      if (shown.current && !visible) mockDismiss = onDismiss
      shown.current = visible
    }, [visible, onDismiss])
    return visible ? children : null
  }
  return { __esModule: true, default: Modal }
})

const PINNED = 'pinned'
const PLAIN = 'plain'
const forgetDevice = jest.fn().mockResolvedValue(undefined)

function seed(ids: string[]) {
  const all = {
    [PINNED]: {
      id: PINNED, url: 'http://pinned.example', label: 'Pinned', apiKey: 't',
      serverPublicKey: 'spk', requireEncryption: true,
      isConnected: false, serverInfo: null, connectionError: null,
    },
    [PLAIN]: {
      id: PLAIN, url: 'http://plain.example', label: 'Plain', apiKey: 't',
      isConnected: false, serverInfo: null, connectionError: null,
    },
  }
  useServersStore.setState({
    servers: Object.fromEntries(ids.map((id) => [id, all[id as keyof typeof all]])),
    activeServerIds: ids,
    displayedServerIds: ids,
    forgetDevice,
  })
}

beforeEach(async () => {
  await cleanup()
  forgetDevice.mockClear()
  await i18n.changeLanguage('en')
  jest.spyOn(wsManager, 'status').mockReturnValue('disconnected')
  jest.spyOn(wsManager, 'onAnyStatusChange').mockReturnValue(() => {})
})

afterEach(() => jest.restoreAllMocks())

describe('ServersStatusModal forget this device', () => {
  it('offers the action for a pinned server only', async () => {
    seed([PLAIN])
    const plain = await renderWithI18n(<ServersStatusModal visible onClose={() => {}} />)
    await fireEvent.press(plain.getByTestId('server-row-dots-btn'))
    expect(plain.getByText('Delete')).toBeTruthy()
    expect(plain.queryByText('Forget this device')).toBeNull()
    await cleanup()

    seed([PINNED])
    const pinned = await renderWithI18n(<ServersStatusModal visible onClose={() => {}} />)
    await fireEvent.press(pinned.getByTestId('server-row-dots-btn'))
    expect(pinned.getByText('Forget this device')).toBeTruthy()
  })

  it('asks for confirmation and forgets the device only on confirm', async () => {
    seed([PINNED])
    const { getByTestId, getByText, queryByTestId } = await renderWithI18n(
      <ServersStatusModal visible onClose={() => {}} />,
    )
    async function ask() {
      await fireEvent.press(getByTestId('server-row-dots-btn'))
      await fireEvent.press(getByText('Forget this device'))
      expect(queryByTestId('dialog')).toBeNull()
      await act(() => mockDismiss?.())
      expect(getByTestId('dialog')).toBeTruthy()
    }
    await ask()
    await fireEvent.press(getByTestId('dialog-action-cancel'))
    expect(forgetDevice).not.toHaveBeenCalled()

    await ask()
    await fireEvent.press(getByTestId('dialog-action-confirm'))
    expect(forgetDevice).toHaveBeenCalledTimes(1)
    expect(forgetDevice).toHaveBeenCalledWith(PINNED)
  })
})
