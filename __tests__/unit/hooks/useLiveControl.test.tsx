/**
 * useLiveControl: the Connect live lease and writes. The contracts:
 *   - a write carries the revision and screen revision the user last saw
 *   - an ambiguous outcome is surfaced and never resent
 *   - a refusal that ends the connection drops the lease
 *   - leaving the screen releases the lease
 */
import { act, renderHook, waitFor } from '@testing-library/react-native'
import { NetworkError } from '@/services/api-client'
import { useLiveControl } from '@/hooks/useLiveControl'

const mockStatus = jest.fn()
const mockScreen = jest.fn()
const mockConnect = jest.fn()
const mockRenew = jest.fn()
const mockDisconnect = jest.fn()
const mockInput = jest.fn()

jest.mock('@/services/external-control', () => ({
  getLiveControlStatus: (...a: string[]) => mockStatus(...a),
  getLiveScreen: (...a: string[]) => mockScreen(...a),
  connectLive: (...a: string[]) => mockConnect(...a),
  renewLive: (...a: string[]) => mockRenew(...a),
  disconnectLive: (...a: string[]) => mockDisconnect(...a),
  sendLiveInput: (...a: string[]) => mockInput(...a),
}))

const STATUS = {
  available: true,
  canView: true,
  canType: true,
  bindingId: 'ext_1',
  bindingRevision: 0,
  paneInMode: false,
  keys: ['enter', 'escape'],
  lease: 'none',
}
const SCREEN = {
  bindingId: 'ext_1',
  cols: 80,
  rows: 24,
  lines: ['> '],
  screenRevision: 'sc_aaaaaaaa',
  capturedAt: '',
  truncated: false,
}
const LEASE = { bindingId: 'ext_1', leaseId: 'lease_1', renewAfterMs: 10_000, revision: 0 }

beforeEach(() => {
  jest.clearAllMocks()
  mockStatus.mockResolvedValue(STATUS)
  mockScreen.mockResolvedValue(SCREEN)
  mockConnect.mockResolvedValue(LEASE)
  mockRenew.mockResolvedValue(LEASE)
  mockDisconnect.mockResolvedValue(undefined)
})

async function connected() {
  const hook = await renderHook(() => useLiveControl('srv', 'conv', { pollMs: 60_000 }))
  await waitFor(() => expect(hook.result.current.load).toBe('ready'))
  await waitFor(() => expect(hook.result.current.screen).not.toBeNull())
  await act(async () => {
    await hook.result.current.connect()
  })
  expect(hook.result.current.connected).toBe(true)
  return hook
}

it('sends text with the seen revisions, and Enter only as its own action', async () => {
  const hook = await connected()
  mockInput.mockResolvedValueOnce(1).mockResolvedValueOnce(2)
  await act(async () => {
    await hook.result.current.sendText('run tests')
  })
  expect(mockInput).toHaveBeenLastCalledWith('srv', 'conv', expect.objectContaining({
    bindingId: 'ext_1',
    leaseId: 'lease_1',
    expectedRevision: 0,
    screenRevision: 'sc_aaaaaaaa',
    action: { type: 'text', text: 'run tests' },
  }))
  await act(async () => {
    await hook.result.current.sendKey('enter')
  })
  expect(mockInput).toHaveBeenLastCalledWith('srv', 'conv', expect.objectContaining({
    expectedRevision: 1,
    action: { type: 'key', key: 'enter' },
  }))
  const ops = mockInput.mock.calls.map((c) => (c[2] as { operationId: string }).operationId)
  expect(new Set(ops).size).toBe(2)
  expect(hook.result.current.revision).toBe(2)
})

it('surfaces an unknown outcome without resending', async () => {
  const hook = await connected()
  mockInput.mockRejectedValueOnce(new NetworkError('timeout', 'TIMEOUT'))
  await act(async () => {
    await hook.result.current.sendKey('enter')
  })
  expect(hook.result.current.problem).toBe('outcome_unknown')
  expect(hook.result.current.connected).toBe(true)
  expect(mockInput).toHaveBeenCalledTimes(1)
})

it('drops the lease when another device took over', async () => {
  const hook = await connected()
  mockInput.mockRejectedValueOnce(new NetworkError('held', 'CONTROL_LEASE_HELD', undefined, 409))
  await act(async () => {
    await hook.result.current.sendText('x')
  })
  expect(hook.result.current.problem).toBe('held_elsewhere')
  expect(hook.result.current.connected).toBe(false)
})

it('keeps the connection on a changed screen and re-reads it', async () => {
  const hook = await connected()
  const reads = mockScreen.mock.calls.length
  mockInput.mockRejectedValueOnce(new NetworkError('changed', 'SCREEN_CHANGED', undefined, 409))
  await act(async () => {
    await hook.result.current.sendKey('enter')
  })
  expect(hook.result.current.problem).toBe('screen_changed')
  expect(hook.result.current.connected).toBe(true)
  await waitFor(() => expect(mockScreen.mock.calls.length).toBeGreaterThan(reads))
})

it('releases the lease on disconnect and on leaving the screen', async () => {
  const hook = await connected()
  await act(async () => {
    await hook.result.current.disconnect()
  })
  expect(mockDisconnect).toHaveBeenCalledWith('srv', 'conv', LEASE)
  expect(hook.result.current.connected).toBe(false)

  const again = await connected()
  await act(async () => {
    await again.unmount()
  })
  expect(mockDisconnect).toHaveBeenCalledTimes(2)
})
