/**
 * The revoke confirmation offers "Revoke and rotate key" beside plain "Revoke".
 * Each server answer to the rotating revoke reads differently: rotated, rotated
 * but lost on restart, too old to rotate (revoked only), and 403 (nothing done).
 */
import React from 'react'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import PairedDevicesScreen from '@/app/paired-devices'
import { NetworkError } from '@/services/api-client'
import { revokeDevice } from '@/services/devices'
import { useServersStore } from '@/stores/servers'
import { createWrapper } from '@/test-utils'
import { answerDialog, currentDialog, mountRootDialogScope } from '@/test-utils/dialogs'
import type { DeviceRevokeResponse } from '@/types/devices'

jest.mock('@/services/devices', () => ({
  ...jest.requireActual('@/services/devices'),
  fetchDevices: jest.fn(async () => ({
    available: true,
    devices: [
      {
        deviceId: 'dev-other',
        name: 'Old iPad',
        capabilities: ['history:read'],
        createdAt: 1,
        lastSeenAt: null,
        revokedAt: null,
      },
    ],
  })),
  revokeDevice: jest.fn(),
}))

const mockRevoke = jest.mocked(revokeDevice)

async function openConfirm() {
  const screen = await render(<PairedDevicesScreen />, { wrapper: createWrapper() })
  await fireEvent.press(await screen.findByTestId('paired-device-revoke-dev-other'))
  const request = currentDialog()
  if (!request) throw new Error('no revoke confirmation')
  return { screen, message: request.message, buttons: request.actions.map((a) => a.label) }
}

function press(label: string) {
  const action = currentDialog()?.actions.find((a) => a.label === label)
  if (!action) throw new Error(`no "${label}" action`)
  return answerDialog(action.id)
}

mountRootDialogScope()

beforeEach(() => {
  jest.clearAllMocks()
  useServersStore.setState({
    servers: {
      s1: { id: 's1', url: 'http://10.0.0.2:7071', apiKey: 'k', isConnected: true, serverInfo: null, connectionError: null },
    },
    activeServerIds: ['s1'],
  })
})

afterEach(() => jest.restoreAllMocks())

describe('paired devices — revoke and rotate key', () => {
  it('offers rotation beside plain revoke and explains who loses access', async () => {
    const { message, buttons } = await openConfirm()

    expect(buttons).toEqual(['Cancel', 'Revoke', 'Revoke and rotate key'])
    expect(message).toContain('paired without encryption')
  })

  it('plain revoke does not ask for rotation', async () => {
    mockRevoke.mockResolvedValue({ ok: true, alreadyRevoked: false })
    const { screen } = await openConfirm()

    await press('Revoke')

    expect(await screen.findByText('Device revoked.')).toBeTruthy()
    expect(mockRevoke).toHaveBeenCalledWith('s1', 'dev-other', false)
  })

  it.each<[string, DeviceRevokeResponse, string]>([
    ['rotated', { ok: true, alreadyRevoked: false, apiKeyRotated: true, persisted: true }, 'Device revoked and shared key rotated.'],
    [
      'rotated in memory only',
      { ok: true, alreadyRevoked: false, apiKeyRotated: true, persisted: false },
      'Device revoked and shared key rotated, but only until the streamer restarts: it was started with --api-key, which brings the old key back.',
    ],
    [
      'an older server that ignored the request',
      { ok: true, alreadyRevoked: false },
      'Device revoked, but this streamer is too old to rotate the shared key. Update it and try again.',
    ],
  ])('reports %s', async (_label, response, expected) => {
    mockRevoke.mockResolvedValue(response)
    const { screen } = await openConfirm()

    await press('Revoke and rotate key')

    expect(await screen.findByText(expected)).toBeTruthy()
    expect(mockRevoke).toHaveBeenCalledWith('s1', 'dev-other', true)
  })

  it('reports a 403 as rotation being unavailable, not as a failed revoke', async () => {
    mockRevoke.mockRejectedValue(new NetworkError('forbidden', undefined, undefined, 403))
    const { screen } = await openConfirm()

    await press('Revoke and rotate key')

    await waitFor(() =>
      expect(
        screen.getByText('This streamer does not allow rotating the shared key, so nothing was revoked.'),
      ).toBeTruthy(),
    )
  })

  it('reports a 403 on a plain revoke as a failed revoke, since no rotation was asked for', async () => {
    mockRevoke.mockRejectedValue(new NetworkError('forbidden', undefined, undefined, 403))
    const { screen } = await openConfirm()

    await press('Revoke')

    expect(await screen.findByText('Could not revoke device.')).toBeTruthy()
  })

  it('still reports a non-403 failure as a failed revoke', async () => {
    mockRevoke.mockRejectedValue(new NetworkError('boom', undefined, undefined, 500))
    const { screen } = await openConfirm()

    await press('Revoke and rotate key')

    expect(await screen.findByText('Could not revoke device.')).toBeTruthy()
  })

  it('does nothing when cancelled or dismissed', async () => {
    await openConfirm()
    await press('Cancel')
    expect(mockRevoke).not.toHaveBeenCalled()
  })

  it('does not revoke on a server that was re-paired while asking', async () => {
    await openConfirm()
    await act(async () => {
      useServersStore.setState((state) => ({
        servers: { ...state.servers, s1: { ...state.servers.s1, apiKey: 'k2' } },
      }))
    })
    await press('Revoke')
    expect(mockRevoke).not.toHaveBeenCalled()
  })
})
