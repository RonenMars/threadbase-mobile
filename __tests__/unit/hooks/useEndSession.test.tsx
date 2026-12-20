import { renderHook, act } from '@testing-library/react-native'
import { useEndSession } from '@/hooks/useEndSession'
import { SessionNotFoundError, type StopWhenIdleResult } from '@/services/api-client'
import { useSessionEndStore } from '@/stores/sessionEnd'
import { currentDialog, mountRootDialogScope, openDialogs } from '@/test-utils/dialogs'

const mockStopMutate = jest.fn<Promise<void>, [{ force?: boolean; delete?: boolean }]>()
const mockWhenIdle = jest.fn<Promise<StopWhenIdleResult>, [{ ignoreWatchers?: boolean }?]>()
jest.mock('@/hooks/useSessionActions', () => ({
  useSessionActions: () => ({
    stopSession: { mutateAsync: mockStopMutate, isPending: false },
    stopWhenIdle: { mutateAsync: mockWhenIdle, isPending: false },
  }),
}))

const mockAcquired = jest.fn(() => false)
jest.mock('@/services/ws-client', () => ({
  wsManager: { isSessionAcquired: () => mockAcquired() },
}))

let mockVersion: string | undefined = '1.96.0'
jest.mock('@/stores/servers', () => ({
  useServersStore: <T,>(sel: (s: { servers: Record<string, { serverInfo: { version?: string } }> }) => T) =>
    sel({ servers: { srv: { serverInfo: { version: mockVersion } } } }),
}))

const KEY = 'srv:sess'

async function setup(live = true) {
  const { result } = await renderHook(() => useEndSession('srv', 'sess', live))
  return result
}

beforeEach(() => {
  mockStopMutate.mockReset()
  mockStopMutate.mockResolvedValue(undefined)
  mockWhenIdle.mockReset()
  mockAcquired.mockReturnValue(false)
  mockVersion = '1.96.0'
  useSessionEndStore.setState({ armed: {}, terminatingAt: {} })
})

mountRootDialogScope()

afterEach(() => jest.restoreAllMocks())

describe('useEndSession — Terminate when done', () => {
  it('re-arms with ignoreWatchers after a plain arm, so a later subscribe cannot cancel it', async () => {
    mockWhenIdle.mockResolvedValueOnce({ status: 'armed' }).mockResolvedValueOnce({ status: 'armed' })
    const result = await setup()
    await act(() => result.current.terminateWhenDone())
    expect(mockWhenIdle.mock.calls).toEqual([[{}], [{ ignoreWatchers: true }]])
    expect(result.current.armed).toBe(true)
  })

  it('arms silently when the only watcher is this phone', async () => {
    mockAcquired.mockReturnValue(true)
    mockWhenIdle
      .mockResolvedValueOnce({ status: 'watchers_present', watcherCount: 1 })
      .mockResolvedValueOnce({ status: 'armed' })
    const result = await setup()
    await act(() => result.current.terminateWhenDone())
    expect(result.current.dialog).toBeNull()
    expect(mockWhenIdle).toHaveBeenLastCalledWith({ ignoreWatchers: true })
    expect(result.current.armed).toBe(true)
  })

  it('asks before arming while another device watches, and arms on confirm', async () => {
    mockAcquired.mockReturnValue(true)
    mockWhenIdle.mockResolvedValueOnce({ status: 'watchers_present', watcherCount: 2 })
    const result = await setup()
    await act(() => result.current.terminateWhenDone())
    expect(result.current.dialog).toBe('watchers')
    expect(mockWhenIdle).toHaveBeenCalledTimes(1)

    mockWhenIdle.mockResolvedValueOnce({ status: 'armed' })
    await act(async () => result.current.confirmWatchers())
    expect(result.current.dialog).toBeNull()
    expect(mockWhenIdle).toHaveBeenLastCalledWith({ ignoreWatchers: true })
    expect(result.current.armed).toBe(true)
  })

  it('stops at killed: an idle session ends on the first call', async () => {
    mockWhenIdle.mockResolvedValueOnce({ status: 'killed' })
    const result = await setup()
    await act(() => result.current.terminateWhenDone())
    expect(mockWhenIdle).toHaveBeenCalledTimes(1)
    expect(result.current.armed).toBe(false)
  })

  it('reports an unexpected response instead of guessing', async () => {
    mockWhenIdle.mockRejectedValueOnce(new Error('stop when idle: unexpected response'))
    const result = await setup()
    await act(() => result.current.terminateWhenDone())
    expect(currentDialog()).toBeDefined()
    expect(result.current.armed).toBe(false)
  })
})

describe('useEndSession — Terminate and Delete', () => {
  it('marks Terminate in flight and clears the mark when it fails', async () => {
    let reject: (err: Error) => void = () => {}
    mockStopMutate.mockReturnValueOnce(new Promise((_, r) => { reject = r }))
    const result = await setup()
    let done: Promise<void> = Promise.resolve()
    await act(async () => { done = result.current.terminate() })
    expect(mockStopMutate).toHaveBeenCalledWith({})
    expect(useSessionEndStore.getState().terminatingAt[KEY]).toEqual(expect.any(Number))

    await act(async () => {
      reject(new Error('offline'))
      await done
    })
    expect(useSessionEndStore.getState().terminatingAt[KEY]).toBeUndefined()
    expect(currentDialog()).toBeDefined()
  })

  it('treats a 404 from Terminate as already ended', async () => {
    mockStopMutate.mockRejectedValueOnce(new SessionNotFoundError('sess'))
    const result = await setup()
    await act(() => result.current.terminate())
    expect(openDialogs()).toHaveLength(0)
  })

  it('still reports a failure that lands after the caller unmounted', async () => {
    let reject: (err: Error) => void = () => {}
    mockStopMutate.mockReturnValueOnce(new Promise((_, r) => { reject = r }))
    const { result, unmount } = await renderHook(() => useEndSession('srv', 'sess', true))
    let done: Promise<void> = Promise.resolve()
    await act(async () => { done = result.current.terminate() })
    await unmount()
    reject(new Error('offline'))
    await done
    expect(currentDialog()).toBeDefined()
  })

  it('Force terminate goes to /kill', async () => {
    const result = await setup()
    await act(() => result.current.forceTerminate())
    expect(mockStopMutate).toHaveBeenCalledWith({ force: true })
  })

  it('Delete sends only after the confirmation, and reports deleting from the tap', async () => {
    let reject: (err: Error) => void = () => {}
    mockStopMutate.mockReturnValueOnce(new Promise((_, r) => { reject = r }))
    const result = await setup()
    await act(async () => result.current.requestDelete())
    expect(result.current.dialog).toBe('delete')
    expect(mockStopMutate).not.toHaveBeenCalled()

    let done: Promise<void> = Promise.resolve()
    await act(async () => { done = result.current.confirmDelete() })
    expect(mockStopMutate).toHaveBeenCalledWith({ delete: true })
    expect(result.current.deleting).toBe(true)
    expect(result.current.dialog).toBeNull()

    await act(async () => {
      reject(new Error('offline'))
      await done
    })
    expect(result.current.deleting).toBe(false)
  })

  it('gates the new actions on server 1.96.0', async () => {
    mockVersion = '1.95.2'
    expect((await setup()).current.supported).toBe(false)
    mockVersion = undefined
    expect((await setup()).current.supported).toBe(false)
  })

  it('drops the marks once the session is no longer live', async () => {
    useSessionEndStore.setState({ armed: { [KEY]: true }, terminatingAt: { [KEY]: 1 } })
    await setup(false)
    expect(useSessionEndStore.getState().armed[KEY]).toBeUndefined()
    expect(useSessionEndStore.getState().terminatingAt[KEY]).toBeUndefined()
  })
})
