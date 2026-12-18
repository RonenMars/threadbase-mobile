import { QueryClient } from '@tanstack/react-query'
import {
  applyConversationUpdate,
  applySessionPhaseToCache,
  applySessionUpdateToEagerCache,
  refreshEagerConversations,
} from '@/lib/eagerCacheSync'
import type { MultiSession, Session } from '@/types/api'

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 'sess-1',
    status: 'idle',
    ptyAttached: false,
    subStatus: null,
    projectPath: '/tmp/p',
    projectName: 'p',
    lastOutput: '',
    elapsedMs: 0,
    promptCount: 0,
    startedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
}

const EAGER_KEY = ['sessions-eager', undefined, 'startedAt', 'all', 'srv1'] as const

describe('applySessionUpdateToEagerCache', () => {
  it('patches an existing row in place without invalidating', () => {
    const qc = new QueryClient()
    const existing: MultiSession[] = [
      { ...makeSession({ id: 'sess-1', status: 'running' }), serverId: 'srv1' },
    ]
    qc.setQueryData(EAGER_KEY, existing)
    const invalidateSpy = jest.spyOn(qc, 'invalidateQueries')

    applySessionUpdateToEagerCache(qc, 'srv1', makeSession({ id: 'sess-1', status: 'waiting_input' }))

    const next = qc.getQueryData<MultiSession[]>(EAGER_KEY)
    expect(next?.[0].status).toBe('waiting_input')
    expect(invalidateSpy).not.toHaveBeenCalled()
  })

  it('invalidates when the session is not in any eager list yet', () => {
    const qc = new QueryClient()
    qc.setQueryData(EAGER_KEY, [
      { ...makeSession({ id: 'other' }), serverId: 'srv1' },
    ] as MultiSession[])
    const invalidateSpy = jest.spyOn(qc, 'invalidateQueries')

    applySessionUpdateToEagerCache(
      qc,
      'srv1',
      makeSession({ id: 'new-external', ownership: 'external', processLiveness: 'alive' }),
    )

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sessions-eager'] })
    // The non-matching list is left untouched (no blind insert).
    expect(qc.getQueryData<MultiSession[]>(EAGER_KEY)).toHaveLength(1)
  })

  it('does not match a same-id row on a different server', () => {
    const qc = new QueryClient()
    qc.setQueryData(EAGER_KEY, [
      { ...makeSession({ id: 'sess-1' }), serverId: 'srv1' },
    ] as MultiSession[])
    const invalidateSpy = jest.spyOn(qc, 'invalidateQueries')

    applySessionUpdateToEagerCache(qc, 'srv2', makeSession({ id: 'sess-1' }))

    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['sessions-eager'] })
  })
})

describe('applySessionPhaseToCache', () => {
  const SESSION_KEY = ['session', 'srv1', 'sess-1']

  it('merges a known phase into the cached session', () => {
    const qc = new QueryClient()
    qc.setQueryData(SESSION_KEY, makeSession({ id: 'sess-1', subStatus: null }))

    applySessionPhaseToCache(qc, 'srv1', 'sess-1', 'thinking')

    expect(qc.getQueryData<Session>(SESSION_KEY)?.subStatus).toBe('thinking')
  })

  it('clears subStatus when phase is null', () => {
    const qc = new QueryClient()
    qc.setQueryData(SESSION_KEY, makeSession({ id: 'sess-1', subStatus: 'working' }))

    applySessionPhaseToCache(qc, 'srv1', 'sess-1', null)

    expect(qc.getQueryData<Session>(SESSION_KEY)?.subStatus).toBeNull()
  })

  it('treats an unrecognised phase string as no phase', () => {
    const qc = new QueryClient()
    qc.setQueryData(SESSION_KEY, makeSession({ id: 'sess-1', subStatus: 'working' }))

    applySessionPhaseToCache(qc, 'srv1', 'sess-1', 'compacting' as 'working')

    expect(qc.getQueryData<Session>(SESSION_KEY)?.subStatus).toBeNull()
  })

  it('does nothing when the session is not cached', () => {
    const qc = new QueryClient()

    applySessionPhaseToCache(qc, 'srv1', 'sess-missing', 'thinking')

    expect(qc.getQueryData<Session>(['session', 'srv1', 'sess-missing'])).toBeUndefined()
  })
})

describe('refreshEagerConversations', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('invalidates the eager conversations list after the debounce window', () => {
    const qc = new QueryClient()
    const invalidateSpy = jest.spyOn(qc, 'invalidateQueries')

    refreshEagerConversations(qc)
    // Debounced: not fired synchronously — a chatty server must not re-drain
    // every page on every conversation_updated frame.
    expect(invalidateSpy).not.toHaveBeenCalled()

    jest.advanceTimersByTime(1000)
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['conversations'] })
  })

  it('coalesces a burst of frames into a single re-drain', () => {
    const qc = new QueryClient()
    const invalidateSpy = jest.spyOn(qc, 'invalidateQueries')

    refreshEagerConversations(qc)
    refreshEagerConversations(qc)
    refreshEagerConversations(qc)
    jest.advanceTimersByTime(1000)

    expect(invalidateSpy).toHaveBeenCalledTimes(1)
  })
})

describe('applyConversationUpdate', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 'c1',
    serverId: 'srv1',
    title: 't',
    projectPath: '/p',
    messageCount: 3,
    lastActivity: '2026-01-01T00:00:00Z',
    ...over,
  })
  const KEY = ['conversations', undefined, 0, 'srv1']
  const frame = (over: Record<string, unknown> = {}) => ({
    conversationId: 'c1',
    messageCount: 9,
    lastActivity: '2026-02-02T00:00:00Z',
    ...over,
  })
  const rowsOf = (qc: QueryClient) =>
    qc.getQueryData<{ pages: { conversations: Record<string, unknown>[] }[] }>(KEY)?.pages[0]
      .conversations
  const seed = (qc: QueryClient, rows = [row()]) =>
    qc.setQueryData(KEY, { pages: [{ conversations: rows }], pageParams: [0] })

  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('marks the cached row alive without a refetch', () => {
    const qc = new QueryClient()
    seed(qc)
    const spy = jest.spyOn(qc, 'invalidateQueries')

    applyConversationUpdate(qc, 'srv1', frame({ processLiveness: 'alive' }))

    expect(rowsOf(qc)?.[0]).toMatchObject({ ownership: 'external', processLiveness: 'alive' })
    expect(rowsOf(qc)?.[0].messageCount).toBe(3)
    jest.advanceTimersByTime(1000)
    expect(spy).not.toHaveBeenCalledWith({ queryKey: ['conversations'] })
  })

  it('clears liveness when the process is gone', () => {
    const qc = new QueryClient()
    seed(qc, [row({ ownership: 'external', processLiveness: 'alive' })])

    applyConversationUpdate(qc, 'srv1', frame({ processLiveness: 'gone' }))

    expect(rowsOf(qc)?.[0].processLiveness).toBeUndefined()
  })

  it('leaves a row on another server with the same id alone', () => {
    const qc = new QueryClient()
    seed(qc, [row({ serverId: 'srv2' })])

    applyConversationUpdate(qc, 'srv1', frame({ processLiveness: 'alive' }))

    expect(rowsOf(qc)?.[0].processLiveness).toBeUndefined()
  })

  it('refreshes the project counts when liveness changes', () => {
    const qc = new QueryClient()
    seed(qc)
    const spy = jest.spyOn(qc, 'invalidateQueries')

    applyConversationUpdate(qc, 'srv1', frame({ processLiveness: 'alive' }))

    expect(spy).toHaveBeenCalledWith({ queryKey: ['project-summaries'] })
  })

  it('refetches the list when an alive row is not cached yet', () => {
    const qc = new QueryClient()
    seed(qc, [row({ id: 'other' })])
    const spy = jest.spyOn(qc, 'invalidateQueries')

    applyConversationUpdate(qc, 'srv1', frame({ processLiveness: 'alive' }))
    jest.advanceTimersByTime(1000)

    expect(spy).toHaveBeenCalledWith({ queryKey: ['conversations'] })
  })

  it('patches count and activity from a line-driven frame, leaving liveness alone', () => {
    const qc = new QueryClient()
    seed(qc, [row({ ownership: 'external', processLiveness: 'alive' })])

    applyConversationUpdate(qc, 'srv1', frame())

    expect(rowsOf(qc)?.[0]).toMatchObject({
      messageCount: 9,
      lastActivity: '2026-02-02T00:00:00Z',
      processLiveness: 'alive',
    })
  })

  it('ignores a liveness value this build does not know', () => {
    const qc = new QueryClient()
    seed(qc)
    const spy = jest.spyOn(qc, 'invalidateQueries')

    applyConversationUpdate(qc, 'srv1', frame({ processLiveness: 'zombie' }))

    expect(spy).not.toHaveBeenCalled()
    expect(rowsOf(qc)?.[0].processLiveness).toBeUndefined()
    expect(rowsOf(qc)?.[0].messageCount).toBe(9)
  })
})

describe('applyConversationUpdate on the eager session list', () => {
  const external = (id: string, serverId = 'srv1'): MultiSession => ({
    ...makeSession({ id, conversationId: id, ownership: 'external', processLiveness: 'alive' }),
    serverId,
    serverLabel: serverId,
  })
  const frame = (processLiveness?: string) => ({
    conversationId: 'ext1',
    messageCount: 1,
    lastActivity: '2026-02-02T00:00:00Z',
    processLiveness,
  })
  const ids = (qc: QueryClient) => qc.getQueryData<MultiSession[]>(EAGER_KEY)?.map((s) => `${s.serverId}/${s.id}`)

  it('drops the External row whose process is gone, without refetching the list', () => {
    const qc = new QueryClient()
    qc.setQueryData(EAGER_KEY, [external('ext1'), external('ext1', 'srv2'), external('ext2')])
    const spy = jest.spyOn(qc, 'invalidateQueries')

    applyConversationUpdate(qc, 'srv1', frame('gone'))

    expect(ids(qc)).toEqual(['srv2/ext1', 'srv1/ext2'])
    expect(spy).not.toHaveBeenCalledWith({ queryKey: ['sessions-eager'] })
  })

  it('keeps a managed row that shares the id', () => {
    const qc = new QueryClient()
    qc.setQueryData(EAGER_KEY, [{ ...external('ext1'), ownership: 'managed' }])

    applyConversationUpdate(qc, 'srv1', frame('gone'))

    expect(ids(qc)).toEqual(['srv1/ext1'])
  })

  it('refetches the list when a newly alive External session is not listed yet', () => {
    const qc = new QueryClient()
    qc.setQueryData(EAGER_KEY, [external('ext2')])
    const spy = jest.spyOn(qc, 'invalidateQueries')

    applyConversationUpdate(qc, 'srv1', frame('alive'))

    expect(spy).toHaveBeenCalledWith({ queryKey: ['sessions-eager'] })
  })

  it('does not refetch the list for an alive session it already holds, or for a line-driven frame', () => {
    const qc = new QueryClient()
    qc.setQueryData(EAGER_KEY, [external('ext1')])
    const spy = jest.spyOn(qc, 'invalidateQueries')

    applyConversationUpdate(qc, 'srv1', frame('alive'))
    applyConversationUpdate(qc, 'srv1', frame())

    expect(spy).not.toHaveBeenCalledWith({ queryKey: ['sessions-eager'] })
    expect(ids(qc)).toEqual(['srv1/ext1'])
  })
})
