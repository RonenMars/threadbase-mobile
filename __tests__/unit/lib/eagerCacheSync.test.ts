import { QueryClient } from '@tanstack/react-query'
import {
  _resetExternalEventsForTests,
  applyConversationUpdate,
  applyExternalEventsSince,
  applyExternalTurnChange,
  applySessionPhaseToCache,
  applySessionUpdateToEagerCache,
  refreshEagerConversations,
} from '@/lib/eagerCacheSync'
import type { ExternalTurn, MultiSession, Session } from '@/types/api'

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

describe('applyExternalTurnChange', () => {
  const turn = (
    state: ExternalTurn['state'],
    updatedAt = '2026-12-01T00:00:00Z',
  ): ExternalTurn => ({ state, updatedAt, source: 'claude-registry', confidence: 'inferred' })
  const external = (
    id: string,
    serverId = 'srv1',
    externalTurn: ExternalTurn | null = turn('idle'),
  ): MultiSession => ({
    ...makeSession({ id, ownership: 'external', processLiveness: 'alive', externalTurn }),
    serverId,
  })
  const rows = (qc: QueryClient) => qc.getQueryData<MultiSession[]>(EAGER_KEY) ?? []
  const frame = (externalTurn: ExternalTurn | null, conversationId = 'ext1') => ({
    conversationId,
    externalTurn,
  })

  let qc: QueryClient
  let invalidate: jest.SpyInstance
  let refetch: jest.SpyInstance
  beforeEach(() => {
    _resetExternalEventsForTests()
    qc = new QueryClient()
    invalidate = jest.spyOn(qc, 'invalidateQueries')
    refetch = jest.spyOn(qc, 'refetchQueries')
  })
  // No frame ever causes a refetch, whatever it matched.
  afterEach(() => {
    expect(invalidate).not.toHaveBeenCalled()
    expect(refetch).not.toHaveBeenCalled()
  })

  it('patches the matching External row and keeps the references of the others', () => {
    const others = [
      external('ext2'),
      external('ext1', 'srv2'),
      { ...external('ext1'), ownership: 'managed' as const },
    ]
    qc.setQueryData(EAGER_KEY, [external('ext1'), ...others])

    applyExternalTurnChange(qc, 'srv1', frame(turn('busy')))

    const [patched, ...rest] = rows(qc)
    expect(patched.externalTurn?.state).toBe('busy')
    rest.forEach((row, i) => expect(row).toBe(others[i]))
    expect(rest.map((r) => r.externalTurn?.state)).toEqual(['idle', 'idle', 'idle'])
  })

  it('patches the row in every eager query', () => {
    const OTHER_KEY = ['sessions-eager', 'projectName', 'asc', '', 'srv1', 0]
    qc.setQueryData(EAGER_KEY, [external('ext1')])
    qc.setQueryData(OTHER_KEY, [external('ext1')])

    applyExternalTurnChange(qc, 'srv1', frame(turn('waiting')))

    expect(rows(qc)[0].externalTurn?.state).toBe('waiting')
    expect(qc.getQueryData<MultiSession[]>(OTHER_KEY)?.[0].externalTurn?.state).toBe('waiting')
  })

  it('clears the turn on null', () => {
    qc.setQueryData(EAGER_KEY, [external('ext1', 'srv1', turn('busy'))])

    applyExternalTurnChange(qc, 'srv1', frame(null))

    expect(rows(qc)[0].externalTurn).toBeNull()
  })

  it('stores a state this build does not know', () => {
    qc.setQueryData(EAGER_KEY, [external('ext1')])

    applyExternalTurnChange(
      qc,
      'srv1',
      frame({ ...turn('idle'), state: 'sleeping' as string as ExternalTurn['state'] }),
    )

    expect(rows(qc)[0].externalTurn?.state).toBe('sleeping')
  })

  it('stores the same state with a newer updatedAt', () => {
    qc.setQueryData(EAGER_KEY, [external('ext1', 'srv1', turn('busy', '2026-12-01T00:00:00Z'))])

    applyExternalTurnChange(qc, 'srv1', frame(turn('busy', '2026-12-01T00:05:00Z')))

    expect(rows(qc)[0].externalTurn).toEqual(turn('busy', '2026-12-01T00:05:00Z'))
  })

  it('returns the same array when no row matches', () => {
    const old = [
      external('ext2'),
      external('ext1', 'srv2'),
      { ...external('ext1'), ownership: 'managed' as const },
    ]
    qc.setQueryData(EAGER_KEY, old)

    applyExternalTurnChange(qc, 'srv1', frame(turn('busy')))

    expect(rows(qc)).toBe(old)
  })

  it('does nothing to a list that has not loaded yet', () => {
    qc.getQueryCache().build(qc, { queryKey: EAGER_KEY })

    applyExternalTurnChange(qc, 'srv1', frame(turn('busy')))

    expect(qc.getQueryData(EAGER_KEY)).toBeUndefined()
  })
})

describe('applyExternalEventsSince', () => {
  const turn = (state: ExternalTurn['state']): ExternalTurn => ({
    state,
    updatedAt: '2026-12-01T00:00:00Z',
    source: 'codex-rollout',
    confidence: 'inferred',
  })
  const external = (id: string, serverId = 'srv1'): MultiSession => ({
    ...makeSession({
      id,
      ownership: 'external',
      processLiveness: 'alive',
      externalTurn: turn('idle'),
    }),
    serverId,
  })
  const liveness = (processLiveness: 'alive' | 'gone') => ({
    conversationId: 'ext1',
    messageCount: 1,
    lastActivity: '2026-12-01T00:00:00Z',
    processLiveness,
  })
  const qc = new QueryClient()
  let now: jest.SpyInstance
  const at = (ms: number) => now.mockReturnValue(ms)

  beforeEach(() => {
    _resetExternalEventsForTests()
    now = jest.spyOn(Date, 'now')
  })
  afterEach(() => now.mockRestore())

  it('applies a turn that arrived at or after the cutoff, and not one before it', () => {
    at(1000)
    applyExternalTurnChange(qc, 'srv1', { conversationId: 'ext1', externalTurn: turn('busy') })

    expect(applyExternalEventsSince([external('ext1')], 1000)[0].externalTurn?.state).toBe('busy')
    expect(applyExternalEventsSince([external('ext1')], 1001)[0].externalTurn?.state).toBe('idle')
  })

  it('applies a remembered null', () => {
    at(1000)
    applyExternalTurnChange(qc, 'srv1', { conversationId: 'ext1', externalTurn: null })

    expect(applyExternalEventsSince([external('ext1')], 0)[0].externalTurn).toBeNull()
  })

  it('applies only to the External row on the same server and keeps the other references', () => {
    at(1000)
    applyExternalTurnChange(qc, 'srv1', { conversationId: 'ext1', externalTurn: turn('busy') })
    const others = [
      external('ext1', 'srv2'),
      { ...external('ext1'), ownership: 'managed' as const },
      external('ext2'),
    ]

    const [patched, ...rest] = applyExternalEventsSince([external('ext1'), ...others], 0)

    expect(patched.externalTurn?.state).toBe('busy')
    rest.forEach((row, i) => expect(row).toBe(others[i]))
  })

  it('drops the External row after gone, under the same cutoff', () => {
    at(1000)
    applyExternalTurnChange(qc, 'srv1', { conversationId: 'ext1', externalTurn: turn('busy') })
    at(2000)
    applyConversationUpdate(qc, 'srv1', liveness('gone'))
    const managed = { ...external('ext1'), ownership: 'managed' as const }

    expect(applyExternalEventsSince([external('ext1'), managed], 2000)).toEqual([managed])
    expect(applyExternalEventsSince([external('ext1')], 2001)[0].externalTurn?.state).toBe('idle')
  })

  it('forgets both the turn and gone once the process is alive again', () => {
    at(1000)
    applyExternalTurnChange(qc, 'srv1', { conversationId: 'ext1', externalTurn: turn('busy') })
    at(2000)
    applyConversationUpdate(qc, 'srv1', liveness('gone'))
    at(3000)
    applyConversationUpdate(qc, 'srv1', liveness('alive'))

    const row = external('ext1')
    expect(applyExternalEventsSince([row], 0)[0]).toBe(row)
  })

  it('lets a turn after gone replace it', () => {
    at(1000)
    applyConversationUpdate(qc, 'srv1', liveness('gone'))
    at(2000)
    applyExternalTurnChange(qc, 'srv1', { conversationId: 'ext1', externalTurn: turn('waiting') })

    expect(applyExternalEventsSince([external('ext1')], 0)[0].externalTurn?.state).toBe('waiting')
  })
})
