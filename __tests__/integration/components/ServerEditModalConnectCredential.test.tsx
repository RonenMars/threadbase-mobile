/**
 * ServerEditModal — add-mode connect credential
 *
 * Every other `wsManager.connect` caller takes its credential from
 * `authToken(server)`, which prefers the device token over the shared key.
 * The add path handed the typed key straight to the socket, so the one place a
 * new server is connected would keep presenting the shared key even once
 * `authToken` starts returning something else. This pins that the modal asks
 * `authToken` rather than reusing what was typed.
 */
import React from 'react'
import { render, fireEvent, waitFor, act } from '@testing-library/react-native'
import { ServerEditModal } from '@/components/servers/ServerEditModal'
import { wsManager } from '@/services/ws-client'

jest.mock('@/components/pair/PairScannerModal', () => ({
  PairScannerModal: () => null,
}))

jest.mock('@/services/ws-client', () => ({
  wsManager: { connect: jest.fn() },
}))

jest.mock('@/services/authed-fetch', () => ({
  ...jest.requireActual('@/services/authed-fetch'),
  authToken: jest.fn(() => 'credential-from-authToken'),
}))

const mockFetch = jest.fn()
global.fetch = mockFetch

beforeEach(() => {
  mockFetch.mockReset()
  ;(wsManager.connect as jest.Mock).mockClear()
})

it('connects a newly added server with the credential authToken picks, not the typed key', async () => {
  mockFetch.mockResolvedValue({ ok: true, status: 200, json: jest.fn().mockResolvedValue([]) })

  const screen = await render(<ServerEditModal visible serverId={null} onClose={jest.fn()} />)
  await fireEvent.changeText(screen.getByTestId('server-edit-url-input'), '192.168.1.1:7070')
  await fireEvent.changeText(screen.getByTestId('server-edit-key-input'), 'typed-shared-key')
  await waitFor(() => expect(screen.getByText('Save')).toBeEnabled())
  await act(async () => {
    await fireEvent.press(screen.getByText('Save'))
  })
  await fireEvent.press(await screen.findByTestId('pair-confirm-add-btn'))

  await waitFor(() => expect(wsManager.connect).toHaveBeenCalled())
  expect((wsManager.connect as jest.Mock).mock.calls[0][2]).toBe('credential-from-authToken')
})
