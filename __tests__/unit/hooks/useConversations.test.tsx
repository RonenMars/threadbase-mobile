import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react-native'
import React from 'react'
import { AppState } from 'react-native'
import {
  useConversation,
  useConversations,
  useConversationSearch,
} from '@/hooks/useConversations'
import { __resetTriggerGuardForTests } from '@/hooks/conversationCursor'
import { NotFoundError } from '@/services/api-client'
import { NOT_FOUND_GRACE_DELAY_MS, NOT_FOUND_GRACE_RETRY_COUNT, queryRetryDelay, shouldRetryQuery } from '@/services/error-policy'
import { useServersStore } from '@/stores/servers'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { createWrapper } from '@/test-utils'

// createWrapper hides its QueryClient; retention tests need to read gcTime
// back off the cache, so this variant exposes the client alongside the wrapper.
function wrapperWithClient() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  return { qc, wrapper }
}

// Captures the trigger effect's onAnyStatusChange listener so tests can drive
// WS connected transitions directly.
let statusListener: ((sid: string, s: string) => void) | null = null

jest.mock('@/services/ws-client', () => ({
  wsManager: {
    // scan_progress was only read by the retired eager drain's tests; the
    // subscription still has to succeed for the hooks that register it.
    onAll: () => () => {},
    onAnyStatusChange: (l: (sid: string, s: string) => void) => {
      statusListener = l
      return () => { statusListener = null }
    },
    getClient: () => ({ on: () => () => {} }),
  },
}))

// Inline the raw snake_case shape — it's private to useConversations.ts and we
// don't want to export it just for tests.
interface RawSessionMeta {
  id: string
  project_name?: string
  project_path?: string
  last_updated_at?: string
  message_count?: number
}

// Bug 32: one failing server must not hide conversations from healthy servers.
// We mock createApiForServer so each serverId can independently resolve/reject.

const handlers: Record<string, (path: string) => Promise<unknown>> = {}
// Records the last If-None-Match header each server's getWithMeta saw, plus a
// per-server responder for the conditional first-page fetch.
const metaHandlers: Record<
  string,
  (path: string, opts?: { headers?: Record<string, string> }) => Promise<unknown>
> = {}

jest.mock('@/services/api-client', () => ({
  ...jest.requireActual('@/services/api-client'),
  createApiForServer: (serverId: string) => ({
    get: (path: string, _opts?: { signal?: AbortSignal }) => {
      const h = handlers[serverId]
      if (!h) return Promise.reject(new Error(`no handler for ${serverId}`))
      return h(path)
    },
    getWithMeta: (path: string, opts?: { headers?: Record<string, string> }) => {
      const h = metaHandlers[serverId]
      if (!h) return Promise.reject(new Error(`no meta handler for ${serverId}`))
      return h(path, opts)
    },
  }),
}))

function rawSession(id: string, projectName = `proj-${id}`): RawSessionMeta {
  return {
    id,
    project_name: projectName,
    project_path: '/tmp/p',
    last_updated_at: '2026-04-18T10:00:00.000Z',
    message_count: 1,
  }
}

function setActiveServers(ids: string[]) {
  const servers: Record<string, any> = {}
  for (const id of ids) {
    servers[id] = {
      id,
      url: 'http://stub',
      apiKey: 'k',
      label: id.toUpperCase(),
      isConnected: true,
      serverInfo: null,
      connectionError: null,
    }
  }
  useServersStore.setState({
    servers,
    activeServerIds: ids,
    displayedServerIds: ids,
  } as any)
}

beforeEach(() => {
  for (const k of Object.keys(handlers)) delete handlers[k]
  for (const k of Object.keys(metaHandlers)) delete metaHandlers[k]
  useServersStore.setState({ servers: {}, activeServerIds: [], displayedServerIds: [] } as any)
  useServerFetchStatusStore.setState({ statuses: {} })
})

function rawConversationPage(id: string, texts: string[]) {
  return {
    meta: { id, project_name: `proj-${id}`, message_count: texts.length },
    messages: texts.map((text, i) => ({ message_index: i, role: 'user', content: [{ type: 'text', text }], timestamp: '2026-06-11T10:00:00.000Z' })),
    message_pagination: { total: texts.length, before_index: texts.length, from_index: 0, has_more_older: false, next_before_index: null },
  }
}

// Builds an anchored-window fixture: `count` messages starting at `fromIndex`,
// out of `total` overall. Pagination fields mirror what the streamer emits
// for msg_limit + anchor_index (or after_index).
function rawAnchoredPage(
  id: string,
  fromIndex: number,
  count: number,
  total: number,
  extra: Record<string, unknown> = {},
) {
  return {
    meta: { id, project_name: `proj-${id}`, message_count: total },
    messages: Array.from({ length: count }, (_, i) => ({
      message_index: fromIndex + i,
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: [{ type: 'text', text: `msg ${fromIndex + i}` }],
      timestamp: '2026-06-11T10:00:00.000Z',
    })),
    message_pagination: {
      total,
      before_index: fromIndex + count,
      from_index: fromIndex,
      has_more_older: fromIndex > 0,
      next_before_index: fromIndex > 0 ? fromIndex : null,
      ...extra,
    },
  }
}

// error banners are held back FAILURE_BANNER_DELAY_MS, on top of the retry waits
jest.setTimeout(15_000)

describe('useConversation — ETag conditional fetch (Task C)', () => {
  it('fetches the first page via getWithMeta and renders messages', async () => {
    setActiveServers(['srv_a'])
    let lastIfNoneMatch: string | undefined
    metaHandlers.srv_a = (_path, opts) => {
      lastIfNoneMatch = opts?.headers?.['If-None-Match']
      return Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c1', ['hello']) })
    }

    const { result } = await renderHook(() => useConversation('srv_a', 'c1'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.data?.messages.length).toBe(1)
    // First-ever fetch has no stored ETag, so no If-None-Match is sent.
    expect(lastIfNoneMatch).toBeUndefined()
  })

  it('degrades gracefully when the server emits no ETag (status 200, etag null)', async () => {
    setActiveServers(['srv_b'])
    metaHandlers.srv_b = () =>
      Promise.resolve({ status: 200, etag: null, body: rawConversationPage('c2', ['a', 'b']) })

    const { result } = await renderHook(() => useConversation('srv_b', 'c2'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.data?.messages.length).toBe(2)
  })

  it('parses resumable + unavailable_reason from the meta', async () => {
    setActiveServers(['srv_c'])
    const page = rawConversationPage('c3', ['hi'])
    page.meta = { ...page.meta, resumable: false, unavailable_reason: 'worktree_removed' } as any
    metaHandlers.srv_c = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })

    const { result } = await renderHook(() => useConversation('srv_c', 'c3'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.data?.resumable).toBe(false)
    expect(result.current.data?.unavailableReason).toBe('worktree_removed')
  })

  it('leaves resumable undefined for older servers that omit it (back-compat)', async () => {
    setActiveServers(['srv_d'])
    metaHandlers.srv_d = () =>
      Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c4', ['hi']) })

    const { result } = await renderHook(() => useConversation('srv_d', 'c4'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.data?.resumable).toBeUndefined()
    expect(result.current.data?.unavailableReason).toBeUndefined()
  })
})

describe('useConversation — assistant prose alongside tool blocks', () => {
  it('keeps top-level text when the assistant message also has tool_use blocks', async () => {
    setActiveServers(['srv_e'])
    const page = {
      meta: { id: 'c5', project_name: 'proj-c5', message_count: 1 },
      messages: [
        {
          message_index: 0,
          role: 'assistant',
          text: 'Let me check that file.',
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'tool_use', id: 'tu_1', name: 'Read', input: {} },
          ],
          timestamp: '2026-06-11T10:00:00.000Z',
        },
      ],
      message_pagination: { total: 1, before_index: 1, from_index: 0, has_more_older: false, next_before_index: null },
    }
    metaHandlers.srv_e = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })

    const { result } = await renderHook(() => useConversation('srv_e', 'c5'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    const blocks = result.current.data!.messages[0].content
    expect(blocks.map((b) => b.type)).toEqual(['thinking', 'text', 'tool_use'])
    expect(blocks[1]).toMatchObject({ type: 'text', text: 'Let me check that file.' })
  })

  it('does not merge text into user tool_result messages (avoids duplicate rendering)', async () => {
    setActiveServers(['srv_f'])
    const page = {
      meta: { id: 'c6', project_name: 'proj-c6', message_count: 1 },
      messages: [
        {
          message_index: 0,
          role: 'user',
          text: 'file contents here',
          is_tool_result: true,
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'file contents here' }],
          timestamp: '2026-06-11T10:00:00.000Z',
        },
      ],
      message_pagination: { total: 1, before_index: 1, from_index: 0, has_more_older: false, next_before_index: null },
    }
    metaHandlers.srv_f = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })

    const { result } = await renderHook(() => useConversation('srv_f', 'c6'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    const blocks = result.current.data!.messages[0].content
    expect(blocks.map((b) => b.type)).toEqual(['tool_result'])
  })
})

describe('useConversation — Claude Code prompt markup', () => {
  // Shape the local streamer served for a Claude Code 2.1.278 session: the pasted
  // prompt keeps its <pasted_content> wrapper in `text`, with no content blocks.
  it('shows a pasted user prompt without its wrapper', async () => {
    setActiveServers(['srv_p'])
    const page = {
      meta: { id: 'c7', project_name: 'proj-c7', message_count: 1 },
      messages: [
        {
          message_index: 0,
          role: 'user',
          text: '<pasted_content id="1643">\nHello, this is typing test\n</pasted_content id="1643">',
          content: [],
          timestamp: '2026-09-21T17:30:00.000Z',
        },
      ],
      message_pagination: { total: 1, before_index: 1, from_index: 0, has_more_older: false, next_before_index: null },
    }
    metaHandlers.srv_p = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })

    const { result } = await renderHook(() => useConversation('srv_p', 'c7'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.data!.messages[0].content).toEqual([{ type: 'text', text: 'Hello, this is typing test' }])
  })

  // Claude Code injects a finished background Task tool's report back into the
  // transcript as role:user text wrapped in <task-notification> — never typed
  // by the human. Rendering it as a normal user bubble reads as if the user
  // had sent it; drop it instead, same treatment as an injected Codex context
  // message (isCodexInjectedContext).
  it('drops a role:user <task-notification> row instead of showing it as a sent message', async () => {
    setActiveServers(['srv_tn'])
    const page = {
      meta: { id: 'c8', project_name: 'proj-c8', message_count: 2 },
      messages: [
        {
          message_index: 0,
          role: 'user',
          text: '<task-notification>\n<task-id>abc123</task-id>\n<status>completed</status>\n</task-notification>\n',
          content: [],
          timestamp: '2026-09-21T17:30:00.000Z',
        },
        {
          message_index: 1,
          role: 'user',
          text: 'what do you think?',
          content: [],
          timestamp: '2026-09-21T17:31:00.000Z',
        },
      ],
      message_pagination: { total: 2, before_index: 2, from_index: 0, has_more_older: false, next_before_index: null },
    }
    metaHandlers.srv_tn = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })

    const { result } = await renderHook(() => useConversation('srv_tn', 'c8'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.data!.messages).toHaveLength(1)
    expect(result.current.data!.messages[0].content).toEqual([{ type: 'text', text: 'what do you think?' }])
  })
})

describe('useConversation — unrenderable rows from a degraded page', () => {
  // Captured from a real streamer serving its SQLite cache tail for a Codex
  // conversation whose project folder had moved: findConversationByUuid returns
  // null, the GET falls back to the tail, and the tail held legacy rows carrying
  // a raw rollout envelope type as `role`, with no text and no content blocks.
  const envelopeRow = (i: number, role: string) => ({
    message_index: i,
    role,
    text: '',
    content: [],
    tool_calls: [],
    timestamp: '2026-07-07T18:41:26.810Z',
  })

  it('drops rows that carry neither text nor content', async () => {
    setActiveServers(['srv_tail'])
    const page = {
      meta: { id: 'c_tail', project_name: 'proj-tail', message_count: 10 },
      messages: [
        envelopeRow(0, 'event_msg'),
        envelopeRow(1, 'response_item'),
        envelopeRow(2, 'event_msg'),
      ],
      message_pagination: { total: 3, before_index: 3, from_index: 0, has_more_older: false, next_before_index: null },
    }
    metaHandlers.srv_tail = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })

    const { result } = await renderHook(() => useConversation('srv_tail', 'c_tail'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    // Every row renders null, so an empty list is the honest answer — counting
    // them leaves the screen black with no empty state.
    expect(result.current.data!.messages).toHaveLength(0)
  })

  it('keeps a row whose only content is a tool block, with no text', async () => {
    setActiveServers(['srv_tool_only'])
    const page = {
      meta: { id: 'c_tool', project_name: 'proj-tool', message_count: 1 },
      messages: [
        {
          message_index: 0,
          role: 'assistant',
          text: '',
          content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: {} }],
          timestamp: '2026-06-11T10:00:00.000Z',
        },
      ],
      message_pagination: { total: 1, before_index: 1, from_index: 0, has_more_older: false, next_before_index: null },
    }
    metaHandlers.srv_tool_only = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })

    const { result } = await renderHook(() => useConversation('srv_tool_only', 'c_tool'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.data!.messages).toHaveLength(1)
  })

  it('keeps the renderable rows when a page mixes both', async () => {
    setActiveServers(['srv_mixed'])
    const page = {
      meta: { id: 'c_mixed', project_name: 'proj-mixed', message_count: 3 },
      messages: [
        envelopeRow(0, 'event_msg'),
        {
          message_index: 1,
          role: 'user',
          text: 'a real question',
          content: [],
          timestamp: '2026-06-11T10:00:00.000Z',
        },
        envelopeRow(2, 'response_item'),
      ],
      message_pagination: { total: 3, before_index: 3, from_index: 0, has_more_older: false, next_before_index: null },
    }
    metaHandlers.srv_mixed = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })

    const { result } = await renderHook(() => useConversation('srv_mixed', 'c_mixed'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    const messages = result.current.data!.messages
    expect(messages).toHaveLength(1)
    expect(messages[0].messageIndex).toBe(1)
  })
})

describe('useConversation — compaction summary rows', () => {
  // Shape the streamer serves since #1190 for Claude Code's generated summary row.
  it('carries is_compact_summary and the token stats onto the adapted message', async () => {
    setActiveServers(['srv_cs'])
    const page = {
      meta: { id: 'c_cs', project_name: 'proj-cs', message_count: 1 },
      messages: [
        {
          message_index: 0,
          role: 'user',
          text: 'This session is being continued from a previous conversation.',
          content: [],
          timestamp: '2026-11-20T13:00:07.952Z',
          is_compact_summary: true,
          compaction: { trigger: 'auto', pre_tokens: 266778, post_tokens: 28645 },
        },
      ],
      message_pagination: { total: 1, before_index: 1, from_index: 0, has_more_older: false, next_before_index: null },
    }
    metaHandlers.srv_cs = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })

    const { result } = await renderHook(() => useConversation('srv_cs', 'c_cs'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.data!.messages[0]).toMatchObject({
      is_compact_summary: true,
      compaction: { trigger: 'auto', preTokens: 266778, postTokens: 28645 },
    })
  })
})

describe('useConversation — messageIndex on adapted rows', () => {
  it('sets messageIndex from the server message_index on a tail page', async () => {
    setActiveServers(['srv_idx_tail'])
    metaHandlers.srv_idx_tail = () =>
      Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_idx', ['a', 'b', 'c']) })

    const { result } = await renderHook(() => useConversation('srv_idx_tail', 'c_idx'), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(result.current.data!.messages.map((m) => m.messageIndex)).toEqual([0, 1, 2])
  })

  it('sets messageIndex from the server message_index on an anchored page', async () => {
    setActiveServers(['srv_idx_anchor'])
    let lastPath = ''
    handlers.srv_idx_anchor = (path) => {
      lastPath = path
      return Promise.resolve(rawAnchoredPage('c_idx_a', 90, 120, 300, { anchor_index: 150, has_more_newer: true, next_after_index: 210 }))
    }

    const { result } = await renderHook(
      () => useConversation('srv_idx_anchor', 'c_idx_a', { anchorIndex: 150 }),
      { wrapper: createWrapper() },
    )
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(lastPath).toContain('msg_limit=120')
    expect(lastPath).toContain('anchor_index=150')
    expect(result.current.data!.messages[0].messageIndex).toBe(90)
    expect(result.current.data!.messages[59].messageIndex).toBe(149)
  })
})

describe('useConversation — anchored window (bidirectional pagination)', () => {
  it('fetches the anchored first page via plain get, bypassing the ETag path', async () => {
    setActiveServers(['srv_anchor'])
    let lastPath = ''
    handlers.srv_anchor = (path) => {
      lastPath = path
      return Promise.resolve(rawAnchoredPage('c_a', 90, 120, 300, { anchor_index: 150, has_more_newer: true, next_after_index: 210 }))
    }
    // Prove the ETag path is never touched: a meta handler that throws would
    // fail the test if getWithMeta were called for the anchored first page.
    metaHandlers.srv_anchor = () => Promise.reject(new Error('must not call getWithMeta for anchored page'))

    const { result } = await renderHook(
      () => useConversation('srv_anchor', 'c_a', { anchorIndex: 150 }),
      { wrapper: createWrapper() },
    )
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(lastPath).toBe('/api/conversations/c_a?msg_limit=120&anchor_index=150')
    expect(result.current.data!.messages.length).toBe(120)
    expect(result.current.hasNewerPage).toBe(true)
  })

  it('chains older pagination from an anchored first page via before_index', async () => {
    setActiveServers(['srv_anchor_older'])
    const paths: string[] = []
    handlers.srv_anchor_older = (path) => {
      paths.push(path)
      if (path.includes('anchor_index')) {
        return Promise.resolve(rawAnchoredPage('c_ao', 90, 120, 300, { anchor_index: 150, has_more_newer: true, next_after_index: 210 }))
      }
      // Older page request: before_index=90.
      return Promise.resolve(rawAnchoredPage('c_ao', 0, 90, 300, { has_more_older: false, next_before_index: null }))
    }

    const { result } = await renderHook(
      () => useConversation('srv_anchor_older', 'c_ao', { anchorIndex: 150 }),
      { wrapper: createWrapper() },
    )
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(result.current.hasNextPage).toBe(true)

    await result.current.fetchNextPage()
    await waitFor(() => expect(result.current.data!.messages.length).toBe(210))

    expect(paths.some((p) => p.includes('before_index=90'))).toBe(true)
    const indexes = result.current.data!.messages.map((m) => m.messageIndex)
    expect(indexes).toEqual(Array.from({ length: 210 }, (_, i) => i))
  })

  it('chains newer pagination from an anchored first page via after_index', async () => {
    setActiveServers(['srv_anchor_newer'])
    const paths: string[] = []
    handlers.srv_anchor_newer = (path) => {
      paths.push(path)
      if (path.includes('anchor_index')) {
        return Promise.resolve(rawAnchoredPage('c_an', 90, 120, 300, { anchor_index: 150, has_more_newer: true, next_after_index: 210 }))
      }
      // Newer page request: after_index=210, reaching the tail.
      return Promise.resolve(rawAnchoredPage('c_an', 210, 90, 300, { has_more_older: true, next_before_index: 210, has_more_newer: false, next_after_index: null }))
    }

    const { result } = await renderHook(
      () => useConversation('srv_anchor_newer', 'c_an', { anchorIndex: 150 }),
      { wrapper: createWrapper() },
    )
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(result.current.hasNewerPage).toBe(true)

    await result.current.fetchNewerPage()
    await waitFor(() => expect(result.current.data!.messages.length).toBe(210))

    expect(paths.some((p) => p.includes('after_index=210'))).toBe(true)
    const indexes = result.current.data!.messages.map((m) => m.messageIndex)
    expect(indexes).toEqual(Array.from({ length: 210 }, (_, i) => i + 90))
    expect(result.current.hasNewerPage).toBe(false)
  })

  it('keeps the tail-view query key and ETag path unchanged when no anchor is given', async () => {
    setActiveServers(['srv_no_anchor'])
    let getWithMetaCalled = false
    metaHandlers.srv_no_anchor = () => {
      getWithMetaCalled = true
      return Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_na', ['x']) })
    }

    const { result } = await renderHook(() => useConversation('srv_no_anchor', 'c_na'), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.data).toBeDefined())

    expect(getWithMetaCalled).toBe(true)
    // Delta-on-open: a tail view with a cached indexed message now exposes a
    // { resume } cursor, so hasNewerPage is true (was falsy before the resume lane).
    expect(result.current.hasNewerPage).toBe(true)
  })
})

describe('useConversation — byte-bounded seed (maxBytes)', () => {
  it('sends max_bytes on the first page only, not on an older (before_index) page', async () => {
    setActiveServers(['srv_seed'])
    const paths: string[] = []
    metaHandlers.srv_seed = (path) => {
      paths.push(path)
      return Promise.resolve({
        status: 200,
        etag: '"v1"',
        body: {
          meta: { id: 'c_seed', project_name: 'proj-c_seed', message_count: 6 },
          messages: [3, 4, 5].map((i) => ({
            message_index: i,
            role: i % 2 === 0 ? 'user' : 'assistant',
            content: [{ type: 'text', text: `msg ${i}` }],
            timestamp: '2026-06-11T10:00:00.000Z',
          })),
          message_pagination: { total: 6, before_index: 6, from_index: 3, has_more_older: true, next_before_index: 3 },
        },
      })
    }
    handlers.srv_seed = (path) => {
      paths.push(path)
      return Promise.resolve(rawAnchoredPage('c_seed', 0, 3, 6, { has_more_older: false, next_before_index: null }))
    }

    const { result } = await renderHook(
      () => useConversation('srv_seed', 'c_seed', { maxBytes: 524_288 }),
      { wrapper: createWrapper() },
    )
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(paths[0]).toContain('max_bytes=524288')

    await result.current.fetchNextPage()
    await waitFor(() => expect(result.current.data!.messages.length).toBe(6))
    expect(paths[1]).toContain('before_index=3')
    expect(paths[1]).not.toContain('max_bytes')
  })

  it('merges the seeded page and the older page at the seam with no duplicate ids', async () => {
    setActiveServers(['srv_seam'])
    metaHandlers.srv_seam = () =>
      Promise.resolve({
        status: 200,
        etag: '"v1"',
        body: {
          meta: { id: 'c_seam', project_name: 'proj-c_seam', message_count: 6 },
          messages: [3, 4, 5].map((i) => ({
            message_index: i,
            role: i % 2 === 0 ? 'user' : 'assistant',
            content: [{ type: 'text', text: `msg ${i}` }],
            timestamp: '2026-06-11T10:00:00.000Z',
          })),
          message_pagination: { total: 6, before_index: 6, from_index: 3, has_more_older: true, next_before_index: 3 },
        },
      })
    handlers.srv_seam = () =>
      Promise.resolve(rawAnchoredPage('c_seam', 0, 3, 6, { has_more_older: false, next_before_index: null }))

    const { result } = await renderHook(
      () => useConversation('srv_seam', 'c_seam', { maxBytes: 524_288 }),
      { wrapper: createWrapper() },
    )
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(result.current.hasNextPage).toBe(true)

    await result.current.fetchNextPage()
    await waitFor(() => expect(result.current.data!.messages.length).toBe(6))

    const indexes = result.current.data!.messages.map((m) => m.messageIndex)
    expect(indexes).toEqual([0, 1, 2, 3, 4, 5])
    const ids = result.current.data!.messages.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(result.current.hasNextPage).toBe(false)
  })

  it('keeps a separate cache entry from the plain tail view for the same conversation', async () => {
    setActiveServers(['srv_seed_key'])
    let calls = 0
    metaHandlers.srv_seed_key = () => {
      calls += 1
      return Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_sk', ['a']) })
    }

    const plain = await renderHook(() => useConversation('srv_seed_key', 'c_sk'), { wrapper: createWrapper() })
    await waitFor(() => expect(plain.result.current.data).toBeDefined())
    const seeded = await renderHook(
      () => useConversation('srv_seed_key', 'c_sk', { maxBytes: 524_288 }),
      { wrapper: createWrapper() },
    )
    await waitFor(() => expect(seeded.result.current.data).toBeDefined())

    // A shared query/ETag key would have let the second mount's conditional
    // GET be served from the first mount's cache (or a mismatched 304) —
    // instead each variant made its own request.
    expect(calls).toBe(2)
  })

  it('drains the after_index delta into the seed entry on mount, so a cache that is behind the server catches up', async () => {
    setActiveServers(['srv_seed_drain'])
    const paths: string[] = []
    // Pre-warm under the seed-suffixed key the maxBytes view reads and writes:
    // messages 0..2 are cached, the server already holds 0..3.
    metaHandlers.srv_seed_drain = () => Promise.reject(new Error('tail fetch must not fire — cache is warm'))
    handlers.srv_seed_drain = (path) => {
      paths.push(path)
      return Promise.resolve(rawAnchoredPage('c_sd', 3, 1, 4, { has_more_newer: false, next_after_index: null }))
    }
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_seed_drain', 'c_sd', 'seed-524288'], warmTailCache('c_sd'))

    const { result } = await renderHook(
      () => useConversation('srv_seed_drain', 'c_sd', { maxBytes: 524_288 }),
      { wrapper },
    )

    await waitFor(() => expect(result.current.data!.messages.length).toBe(4))
    expect(paths.filter((p) => p.includes('after_index=3'))).toHaveLength(1)
    // The plain tail entry is never created or touched by the seed view's drain.
    expect(qc.getQueryData(['conversation', 'srv_seed_drain', 'c_sd'])).toBeUndefined()
  })
})

describe('useConversation — { resume } delta on the tail view', () => {
  it('resumes from the derived cursor: after_index GET, plain get (no If-None-Match), merges newer messages', async () => {
    setActiveServers(['srv_resume'])
    const paths: string[] = []
    // Tail first page: messages 0..2, total 3. No has_more_newer field (plain tail).
    metaHandlers.srv_resume = () =>
      Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_r', ['a', 'b', 'c']) })
    // after_index=3 delta: two new messages 3,4 out of total 5, no more newer.
    handlers.srv_resume = (path) => {
      paths.push(path)
      return Promise.resolve(
        rawAnchoredPage('c_r', 3, 2, 5, { has_more_newer: false, next_after_index: null }),
      )
    }

    const { result } = await renderHook(() => useConversation('srv_resume', 'c_r'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data!.messages.length).toBe(3))

    // Cursor = max index = 2 → hasNewerPage true on the tail view now.
    expect(result.current.hasNewerPage).toBe(true)

    await result.current.fetchNewerPage()
    await waitFor(() => expect(result.current.data!.messages.length).toBe(5))

    // The server window is [after_index, …) INCLUSIVE, so resuming from held
    // max index 2 must request after_index=3 — asking with 2 re-downloads the
    // tail message and appends a duplicate-id row on every delta poll.
    expect(paths.some((p) => p.includes('after_index=3'))).toBe(true)
    expect(paths.some((p) => p.includes('after_index=2'))).toBe(false)
    expect(paths.some((p) => p.includes('msg_limit=80'))).toBe(true)
    // Delta path must NOT send If-None-Match (it's a plain get, not getWithMeta).
    const indexes = result.current.data!.messages.map((m) => m.messageIndex)
    expect(indexes).toEqual([0, 1, 2, 3, 4])
  })

  it('drops duplicate message indexes when a delta page overlaps already-held rows', async () => {
    setActiveServers(['srv_dup'])
    // Tail first page: messages 0..2.
    metaHandlers.srv_dup = () =>
      Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_d', ['a', 'b', 'c']) })
    // Overlapping delta: the server re-sends index 2 alongside the new index 3
    // (inclusive-window behavior). The flatten must keep exactly one row per
    // message_index — duplicate ids break FlashList's keyExtractor and its
    // maintainVisibleContentPosition anchor (phantom blank space + scroll jumps).
    handlers.srv_dup = () =>
      Promise.resolve(rawAnchoredPage('c_d', 2, 2, 4, { has_more_newer: false, next_after_index: null }))

    const { result } = await renderHook(() => useConversation('srv_dup', 'c_d'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data!.messages.length).toBe(3))

    await result.current.fetchNewerPage()
    await waitFor(() => expect(result.current.data!.messages.length).toBe(4))

    const indexes = result.current.data!.messages.map((m) => m.messageIndex)
    expect(indexes).toEqual([0, 1, 2, 3])
    const ids = result.current.data!.messages.map((m) => m.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('does not expose a resume cursor when no messages are cached (fresh install)', async () => {
    setActiveServers(['srv_fresh'])
    metaHandlers.srv_fresh = () =>
      Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_f', []) })

    const { result } = await renderHook(() => useConversation('srv_fresh', 'c_f'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())

    // No indexed messages → no cursor → hasNewerPage stays falsy.
    expect(result.current.hasNewerPage).toBeFalsy()
  })
})

describe('useConversations — partial failure (Bug 32)', () => {
  it('returns conversations from healthy server when other server fails', async () => {
    setActiveServers(['srv-A', 'srv-B'])

    handlers['srv-A'] = () =>
      Promise.resolve([rawSession('a1'), rawSession('a2')]) as Promise<unknown>
    handlers['srv-B'] = () => Promise.reject(new Error('boom'))

    const { result } = await renderHook(() => useConversations(), { wrapper: createWrapper() })

    await waitFor(() => expect(result.current.data?.pages.length).toBe(1), { timeout: 6000 })

    const ids = result.current.data!.pages[0].conversations.map((c) => c.id)
    expect(ids).toEqual(expect.arrayContaining(['a1', 'a2']))
    expect(ids).toHaveLength(2)
    expect(result.current.isError).toBe(false)
  })

  it('records the failing server in the fetch-status store', async () => {
    setActiveServers(['srv-A', 'srv-B'])

    handlers['srv-A'] = () => Promise.resolve([rawSession('a1')]) as Promise<unknown>
    handlers['srv-B'] = () => Promise.reject(new Error('host unreachable'))

    const { result } = await renderHook(() => useConversations(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined(), { timeout: 6000 })

    expect(useServerFetchStatusStore.getState().statuses['srv-A']?.status).toBe('ok')
    await waitFor(() => {
      const b = useServerFetchStatusStore.getState().statuses['srv-B']
      expect(b?.status).toBe('error')
      expect(b?.error).toContain('host unreachable')
    }, { timeout: 6000 })
  })

  it('preserves an explicit warm-up response instead of recording a fetch error', async () => {
    setActiveServers(['srv-A'])
    handlers['srv-A'] = () => Promise.reject({
      code: 'SERVER_WARMING_UP',
      warmupState: 'startup',
    })

    const { result } = await renderHook(() => useConversations(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 6000 })

    expect(useServerFetchStatusStore.getState().statuses['srv-A']).toMatchObject({
      status: 'warming_up',
      warmupState: 'startup',
    })
  })

  it('single failing server still surfaces as a query error', async () => {
    setActiveServers(['srv-A'])
    handlers['srv-A'] = () => Promise.reject(new Error('down'))

    const { result } = await renderHook(() => useConversations(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 6000 })
    expect(result.current.data).toBeUndefined()
  })

  it('keeps healthy results when peers are slow, offline, or malformed', async () => {
    setActiveServers(['srv-healthy', 'srv-slow', 'srv-offline', 'srv-malformed'])

    handlers['srv-healthy'] = () =>
      Promise.resolve([rawSession('healthy-1')]) as Promise<unknown>
    handlers['srv-slow'] = () =>
      new Promise((resolve) => {
        setTimeout(() => resolve([rawSession('slow-1')]), 40)
      })
    handlers['srv-offline'] = () => Promise.reject(new Error('ECONNREFUSED'))
    handlers['srv-malformed'] = () => Promise.reject(new Error('Unexpected token < in JSON'))

    const { result } = await renderHook(() => useConversations(), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data?.pages.length).toBe(1), { timeout: 6000 })

    const ids = result.current.data!.pages[0].conversations.map((c) => c.id)
    expect(ids).toEqual(expect.arrayContaining(['healthy-1', 'slow-1']))
    expect(ids).toHaveLength(2)
    expect(result.current.isError).toBe(false)

    const statuses = useServerFetchStatusStore.getState().statuses
    expect(statuses['srv-healthy']?.status).toBe('ok')
    expect(statuses['srv-slow']?.status).toBe('ok')
    // failures are held back FAILURE_BANNER_DELAY_MS before they land
    await waitFor(() => {
      const st = useServerFetchStatusStore.getState().statuses
      expect(st['srv-offline']?.status).toBe('error')
      expect(st['srv-malformed']?.status).toBe('error')
    }, { timeout: 6000 })
  })
})

describe('useConversations — refreshEpoch is consumed once, not sticky', () => {
  it('sends refresh=1 only on the fetch that follows a bumped epoch, not on later refetches at the same epoch', async () => {
    setActiveServers(['srv-A'])
    const paths: string[] = []
    handlers['srv-A'] = (path: string) => {
      paths.push(path)
      return Promise.resolve([rawSession('a1')]) as Promise<unknown>
    }

    const { result, rerender } = await renderHook(
      ({ epoch }: { epoch: number }) => useConversations(undefined, epoch),
      { wrapper: createWrapper(), initialProps: { epoch: 0 } },
    )
    await waitFor(() => expect(result.current.data?.pages.length).toBe(1))
    expect(paths[0]).not.toContain('refresh=1')

    // Simulates pull-to-refresh: epoch bumps, a new queryKey fires a fresh fetch.
    rerender({ epoch: 1 })
    await waitFor(() => expect(paths.length).toBe(2))
    expect(paths[1]).toContain('refresh=1')

    // Simulates an automatic refetch (reconnect/refocus) at the SAME epoch —
    // must not re-send refresh=1, or every later poll forces a full streamer rescan.
    await act(async () => {
      await result.current.refetch()
    })
    await waitFor(() => expect(paths.length).toBe(3))
    expect(paths[2]).not.toContain('refresh=1')
  })
})

describe('useConversationSearch — partial failure (Bug 32)', () => {
  it('returns matches from healthy server when other server fails', async () => {
    setActiveServers(['srv-A', 'srv-B'])

    handlers['srv-A'] = () => Promise.resolve([rawSession('a1', 'alpha')]) as Promise<unknown>
    handlers['srv-B'] = () => Promise.reject(new Error('5xx'))

    const { result } = await renderHook(() => useConversationSearch('alpha'), {
      wrapper: createWrapper(),
    })
    await waitFor(() => expect(result.current.data).toBeDefined(), { timeout: 6000 })

    expect(result.current.data!.conversations.map((c) => c.id)).toEqual(['a1'])
    expect(result.current.isError).toBe(false)
  })
})

describe('external liveness fields (search rows and detail meta)', () => {
  it('search: carries ownership + processLiveness when the server sends them', async () => {
    setActiveServers(['srv-L'])
    handlers['srv-L'] = () =>
      Promise.resolve([{ ...rawSession('l1'), ownership: 'external', processLiveness: 'alive' }])
    const { result } = await renderHook(() => useConversationSearch('l1'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined(), { timeout: 6000 })
    const row = result.current.data!.conversations[0]
    expect(row.ownership).toBe('external')
    expect(row.processLiveness).toBe('alive')
  })

  it('search: a streamer without the fields yields rows without them', async () => {
    setActiveServers(['srv-N'])
    handlers['srv-N'] = () => Promise.resolve([rawSession('n1')])
    const { result } = await renderHook(() => useConversationSearch('n1'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined(), { timeout: 6000 })
    const row = result.current.data!.conversations[0]
    expect(row.ownership).toBeUndefined()
    expect(row.processLiveness).toBeUndefined()
  })

  it('search: drops values this build does not know instead of passing them through', async () => {
    setActiveServers(['srv-U'])
    handlers['srv-U'] = () =>
      Promise.resolve([{ ...rawSession('u1'), ownership: 'quantum', processLiveness: 'gone' }])
    const { result } = await renderHook(() => useConversationSearch('u1'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined(), { timeout: 6000 })
    const row = result.current.data!.conversations[0]
    expect(row.ownership).toBeUndefined()
    expect(row.processLiveness).toBeUndefined()
  })

  it('detail: carries the fields from meta', async () => {
    setActiveServers(['srv_ext'])
    const page = rawConversationPage('c_ext', ['hi'])
    page.meta = { ...page.meta, ownership: 'external', processLiveness: 'alive' } as any
    metaHandlers.srv_ext = () => Promise.resolve({ status: 200, etag: '"v1"', body: page })
    const { result } = await renderHook(() => useConversation('srv_ext', 'c_ext'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(result.current.data?.ownership).toBe('external')
    expect(result.current.data?.processLiveness).toBe('alive')
  })

  it('detail: absent on an older streamer', async () => {
    setActiveServers(['srv_old'])
    metaHandlers.srv_old = () =>
      Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_old', ['hi']) })
    const { result } = await renderHook(() => useConversation('srv_old', 'c_old'), { wrapper: createWrapper() })
    await waitFor(() => expect(result.current.data).toBeDefined())
    expect(result.current.data?.ownership).toBeUndefined()
    expect(result.current.data?.processLiveness).toBeUndefined()
  })
})

describe('useConversation — retention gcTime', () => {
  it('gives the plain tail query a 7-day gcTime', async () => {
    setActiveServers(['srv_gc_tail'])
    metaHandlers.srv_gc_tail = () =>
      Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_gc', ['x']) })
    const { qc, wrapper } = wrapperWithClient()

    const { result } = await renderHook(() => useConversation('srv_gc_tail', 'c_gc'), { wrapper })
    await waitFor(() => expect(result.current.data).toBeDefined())

    const q = qc.getQueryCache().find({ queryKey: ['conversation', 'srv_gc_tail', 'c_gc'] })
    expect(q?.gcTime).toBe(1000 * 60 * 60 * 24 * 7)
  })

  it('keeps anchored windows at the 5-minute default gcTime', async () => {
    setActiveServers(['srv_gc_anchor'])
    handlers.srv_gc_anchor = () =>
      Promise.resolve(rawAnchoredPage('c_gca', 90, 120, 300, { anchor_index: 150, has_more_newer: true, next_after_index: 210 }))
    const { qc, wrapper } = wrapperWithClient()

    const { result } = await renderHook(
      () => useConversation('srv_gc_anchor', 'c_gca', { anchorIndex: 150 }),
      { wrapper },
    )
    await waitFor(() => expect(result.current.data).toBeDefined())

    const q = qc.getQueryCache().find({ queryKey: ['conversation', 'srv_gc_anchor', 'c_gca', 'anchor-150'] })
    expect(q?.gcTime).toBe(1000 * 60 * 5)
  })
})

describe('useConversation — 404 grace on the session seed view', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  // The real client defaults: shouldRetryQuery never retries a 404 on its own.
  function realPolicyWrapper() {
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: shouldRetryQuery, retryDelay: queryRetryDelay } },
    })
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    )
    return { qc, wrapper }
  }

  it('retries a 404 quietly until the conversation exists, never reaching error state', async () => {
    setActiveServers(['srv_g'])
    let calls = 0
    metaHandlers.srv_g = () => {
      calls += 1
      if (calls <= 3) return Promise.reject(new NotFoundError('/api/conversations/c_g'))
      return Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_g', ['hi']) })
    }
    const { wrapper } = realPolicyWrapper()
    const { result } = await renderHook(
      () => useConversation('srv_g', 'c_g', { maxBytes: 524_288 }),
      { wrapper },
    )
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await jest.advanceTimersByTimeAsync(NOT_FOUND_GRACE_DELAY_MS)
      })
      expect(result.current.error).toBeNull()
    }
    await waitFor(() => expect(result.current.data?.messages).toHaveLength(1))
    expect(calls).toBe(4)
  })

  it('still surfaces a 404 that outlasts the grace period', async () => {
    setActiveServers(['srv_g2'])
    let calls = 0
    metaHandlers.srv_g2 = () => {
      calls += 1
      return Promise.reject(new NotFoundError('/api/conversations/c_g2'))
    }
    const { wrapper } = realPolicyWrapper()
    const { result } = await renderHook(
      () => useConversation('srv_g2', 'c_g2', { maxBytes: 524_288 }),
      { wrapper },
    )
    await act(async () => {
      await jest.advanceTimersByTimeAsync(NOT_FOUND_GRACE_DELAY_MS * NOT_FOUND_GRACE_RETRY_COUNT)
    })
    await waitFor(() => expect(result.current.error).toBeInstanceOf(NotFoundError))
    expect(calls).toBe(NOT_FOUND_GRACE_RETRY_COUNT + 1)
  })

  it('does not retry a 404 on a conversation opened outside a session (no maxBytes)', async () => {
    setActiveServers(['srv_g3'])
    let calls = 0
    metaHandlers.srv_g3 = () => {
      calls += 1
      return Promise.reject(new NotFoundError('/api/conversations/c_g3'))
    }
    const { wrapper } = realPolicyWrapper()
    const { result } = await renderHook(() => useConversation('srv_g3', 'c_g3'), { wrapper })
    await waitFor(() => expect(result.current.error).toBeInstanceOf(NotFoundError))
    expect(calls).toBe(1)
  })
})

describe('useConversation — retry hygiene', () => {
  it('does not refetch the page chain on remount within staleTime', async () => {
    setActiveServers(['srv_stale'])
    let getWithMetaCalls = 0
    metaHandlers.srv_stale = () => {
      getWithMetaCalls += 1
      return Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_s', ['a']) })
    }
    const { wrapper } = wrapperWithClient()

    const first = await renderHook(() => useConversation('srv_stale', 'c_s'), { wrapper })
    await waitFor(() => expect(first.result.current.data).toBeDefined())
    expect(getWithMetaCalls).toBe(1)

    // Remount against the same client + warm cache: refetchOnMount:false + fresh
    // (staleTime 15s) means no second tail fetch.
    const second = await renderHook(() => useConversation('srv_stale', 'c_s'), { wrapper })
    await waitFor(() => expect(second.result.current.data).toBeDefined())
    expect(getWithMetaCalls).toBe(1)
  })

  it('sets a 15s staleTime and disables the three auto-refetch triggers on the query', async () => {
    setActiveServers(['srv_opts'])
    metaHandlers.srv_opts = () =>
      Promise.resolve({ status: 200, etag: '"v1"', body: rawConversationPage('c_o', ['a']) })
    const { qc, wrapper } = wrapperWithClient()

    const { result } = await renderHook(() => useConversation('srv_opts', 'c_o'), { wrapper })
    await waitFor(() => expect(result.current.data).toBeDefined())

    const q = qc.getQueryCache().find({ queryKey: ['conversation', 'srv_opts', 'c_o'] })
    const opts = q?.options as {
      staleTime?: number
      refetchOnMount?: boolean
      refetchOnWindowFocus?: boolean
      refetchOnReconnect?: boolean
    }
    expect(opts.staleTime).toBe(15_000)
    expect(opts.refetchOnMount).toBe(false)
    expect(opts.refetchOnWindowFocus).toBe(false)
    expect(opts.refetchOnReconnect).toBe(false)
  })
})

// A cached tail InfiniteData with messages 0..2 and pageParam -1.
function warmTailCache(id: string) {
  return {
    pages: [rawConversationPage(id, ['a', 'b', 'c'])],
    pageParams: [-1],
  }
}

describe('useConversation — consolidated delta trigger', () => {
  beforeEach(() => __resetTriggerGuardForTests())

  it('enabled: false suppresses the trigger — warm cache, zero network', async () => {
    setActiveServers(['srv_dis'])
    const paths: string[] = []
    handlers.srv_dis = (path) => {
      paths.push(path)
      return Promise.resolve(rawAnchoredPage('c_dis', 3, 1, 4, { has_more_newer: false, next_after_index: null }))
    }
    metaHandlers.srv_dis = () => Promise.reject(new Error('no tail fetch expected'))
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_dis', 'c_dis'], warmTailCache('c_dis'))

    await renderHook(() => useConversation('srv_dis', 'c_dis', { enabled: false }), { wrapper })

    // Imperative fetches bypass react-query's `enabled`, so without the effect
    // gate this would fire a delta. Give any stray trigger time to surface.
    await new Promise((r) => setTimeout(r, 50))
    expect(paths).toHaveLength(0)
  })

  it('drainEnabled: false holds every trigger; re-enabling drains exactly once', async () => {
    setActiveServers(['srv_blur'])
    const paths: string[] = []
    handlers.srv_blur = (path) => {
      paths.push(path)
      return Promise.resolve(rawAnchoredPage('c_blur', 3, 1, 4, { has_more_newer: false, next_after_index: null }))
    }
    metaHandlers.srv_blur = () => Promise.reject(new Error('no tail fetch expected'))
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_blur', 'c_blur'], warmTailCache('c_blur'))

    const { result, rerender } = await renderHook(
      ({ drainEnabled }: { drainEnabled: boolean }) => useConversation('srv_blur', 'c_blur', { drainEnabled }),
      { wrapper, initialProps: { drainEnabled: false } },
    )
    await act(async () => {
      statusListener?.('srv_blur', 'connected')
      result.current.triggerDelta()
      await new Promise((r) => setTimeout(r, 50))
    })
    expect(paths).toHaveLength(0)
    // Held, not disabled: the cached transcript still renders.
    expect(result.current.data!.messages.length).toBe(3)

    await rerender({ drainEnabled: true })
    await waitFor(() => expect(paths.filter((p) => p.includes('after_index=3'))).toHaveLength(1))
    expect(paths).toHaveLength(1)
  })

  it('fires one after_index delta on mount when a cursor exists in the warm cache', async () => {
    setActiveServers(['srv_mt'])
    const paths: string[] = []
    handlers.srv_mt = (path) => {
      paths.push(path)
      return Promise.resolve(rawAnchoredPage('c_mt', 3, 1, 4, { has_more_newer: false, next_after_index: null }))
    }
    metaHandlers.srv_mt = () => Promise.reject(new Error('tail fetch must not fire — cache is warm'))
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_mt', 'c_mt'], warmTailCache('c_mt'))

    const { result } = await renderHook(() => useConversation('srv_mt', 'c_mt'), { wrapper })

    // Warm cache holds 0..2, and the server window is inclusive of after_index,
    // so resuming asks for the first index we do NOT have: 3.
    await waitFor(() => expect(paths.filter((p) => p.includes('after_index=3'))).toHaveLength(1))
    await waitFor(() => expect(result.current.data!.messages.length).toBe(4))
    // Only the delta fired, never a tail (-1) fetch.
    expect(paths.every((p) => p.includes('after_index'))).toBe(true)
  })

  it('drains a >80-message backlog across sequential after_index pages, guard stamped once', async () => {
    setActiveServers(['srv_drain'])
    const paths: string[] = []
    // Warm cache holds 0..2, so the first hop asks for index 3 — the server
    // window is [after_index, after_index + limit), inclusive of the cursor.
    // Backlog: 3 pages.
    handlers.srv_drain = (path) => {
      paths.push(path)
      if (path.includes('after_index=3')) {
        // 80 new (3..82), more newer.
        return Promise.resolve(rawAnchoredPage('c_dr', 3, 80, 243, { has_more_newer: true, next_after_index: 83 }))
      }
      if (path.includes('after_index=83')) {
        return Promise.resolve(rawAnchoredPage('c_dr', 83, 80, 243, { has_more_newer: true, next_after_index: 163 }))
      }
      // after_index=163 → last 80 (163..242), no more.
      return Promise.resolve(rawAnchoredPage('c_dr', 163, 80, 243, { has_more_newer: false, next_after_index: null }))
    }
    metaHandlers.srv_drain = () => Promise.reject(new Error('no tail fetch expected'))
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_drain', 'c_dr'], warmTailCache('c_dr'))

    const { result } = await renderHook(() => useConversation('srv_drain', 'c_dr'), { wrapper })

    await waitFor(() => expect(result.current.data!.messages.length).toBe(243))
    // Exactly three sequential after_index GETs.
    const afterPaths = paths.filter((p) => p.includes('after_index'))
    expect(afterPaths).toHaveLength(3)
    expect(afterPaths[0]).toContain('after_index=3')
    expect(afterPaths[1]).toContain('after_index=83')
    expect(afterPaths[2]).toContain('after_index=163')
    // Full range 0..242, no gap.
    const indexes = result.current.data!.messages.map((m) => m.messageIndex)
    expect(indexes).toEqual(Array.from({ length: 243 }, (_, i) => i))
  })

  it('strips the empty husk on an empty-200 delta and stays resumable', async () => {
    setActiveServers(['srv_empty'])
    let deltaCalls = 0
    handlers.srv_empty = () => {
      deltaCalls += 1
      return Promise.resolve(rawAnchoredPage('c_e', 3, 0, 3, { has_more_newer: false, next_after_index: null }))
    }
    metaHandlers.srv_empty = () => Promise.reject(new Error('no tail fetch'))
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_empty', 'c_e'], warmTailCache('c_e'))

    const { result } = await renderHook(() => useConversation('srv_empty', 'c_e'), { wrapper })

    await waitFor(() => expect(deltaCalls).toBe(1))
    // Empty page stripped → back to the original single cached page.
    await waitFor(() => {
      const data = qc.getQueryData(['conversation', 'srv_empty', 'c_e']) as { pages: unknown[] }
      expect(data.pages).toHaveLength(1)
    })
    expect(result.current.data!.messages.length).toBe(3)
    // Still resumable afterward: hasNewerPage stays true (cursor still exists).
    expect(result.current.hasNewerPage).toBe(true)
  })

  it('discards + refetches tail when total <= cursor (truncation), no merge', async () => {
    setActiveServers(['srv_trunc'])
    let tailRefetches = 0
    // Delta reports total=2 while our cursor is 2 → total === cursor → invalid.
    handlers.srv_trunc = () =>
      Promise.resolve(rawAnchoredPage('c_t', 3, 1, 2, { has_more_newer: false, next_after_index: null }))
    metaHandlers.srv_trunc = () => {
      tailRefetches += 1
      return Promise.resolve({ status: 200, etag: '"v2"', body: rawConversationPage('c_t', ['x', 'y']) })
    }
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_trunc', 'c_t'], warmTailCache('c_t'))

    const { result } = await renderHook(() => useConversation('srv_trunc', 'c_t'), { wrapper })

    // The invalid delta triggers resetQueries → discard + refetch from -1 (getWithMeta).
    await waitFor(() => expect(tailRefetches).toBeGreaterThanOrEqual(1))
    await waitFor(() => expect(result.current.data!.messages.map((m) => m.messageIndex)).toEqual([0, 1]))
  })

  it('WS flap ×5 within 5s fires at most one delta, zero tail refetches', async () => {
    jest.useFakeTimers()
    setActiveServers(['srv_flap'])
    let deltaCalls = 0
    handlers.srv_flap = () => {
      deltaCalls += 1
      return Promise.resolve(rawAnchoredPage('c_fl', 3, 1, 4, { has_more_newer: false, next_after_index: null }))
    }
    let tailCalls = 0
    metaHandlers.srv_flap = () => { tailCalls += 1; return Promise.reject(new Error('no tail')) }
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_flap', 'c_fl'], warmTailCache('c_fl'))

    const { unmount } = await renderHook(() => useConversation('srv_flap', 'c_fl'), { wrapper })
    // Mount already fired one. Clear it so we measure the flaps in isolation.
    await waitFor(() => expect(deltaCalls).toBe(1))

    for (let i = 0; i < 5; i++) {
      statusListener?.('srv_flap', 'connected')
      await act(() => jest.advanceTimersByTime(500)) // 5 × 500ms = 2.5s, inside the 5s guard
    }
    await waitFor(() => expect(deltaCalls).toBe(1)) // guard held — still just the mount delta
    expect(tailCalls).toBe(0)
    unmount()
    jest.useRealTimers()
  })

  it('foreground fires one delta; a later foreground after an empty-200 fires a fresh delta (not latched)', async () => {
    jest.useFakeTimers()
    setActiveServers(['srv_fg'])
    // Both foreground deltas return empty-200 (nothing new) — the point is that
    // the SECOND foreground still issues a request, proving no latch.
    let deltaCalls = 0
    handlers.srv_fg = () => {
      deltaCalls += 1
      return Promise.resolve(rawAnchoredPage('c_fg', 3, 0, 3, { has_more_newer: false, next_after_index: null }))
    }
    metaHandlers.srv_fg = () => Promise.reject(new Error('no tail fetch expected'))

    // Capture every AppState 'change' listener the render tree registers —
    // react-query's own focusManager also subscribes to 'change' (via
    // services/query-client.ts), so a single-slot capture can be clobbered by
    // that unrelated listener. Fire the whole list, matching real AppState fan-out.
    // Deliberately never mockRestore(): the real AppState.addEventListener
    // throws in this test environment (no native module), so restoring it
    // would break every AppState subscription — including this effect's —
    // in tests that run after this one in the same file.
    const appStateHandlers: ((s: string) => void)[] = []
    jest.spyOn(AppState, 'addEventListener').mockImplementation((event, handler) => {
      if (event === 'change') appStateHandlers.push(handler as (s: string) => void)
      return { remove: jest.fn() } as never
    })
    const fireForeground = () => appStateHandlers.forEach((h) => h('active'))

    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_fg', 'c_fg'], warmTailCache('c_fg'))

    const { unmount } = await renderHook(() => useConversation('srv_fg', 'c_fg'), { wrapper })
    // Mount already fired one delta; strip pass leaves the single cached page.
    await waitFor(() => expect(deltaCalls).toBe(1))
    await waitFor(() => {
      const d = qc.getQueryData(['conversation', 'srv_fg', 'c_fg']) as { pages: unknown[] }
      expect(d.pages).toHaveLength(1)
    })

    // First foreground within the 5s guard → blocked (still 1).
    fireForeground()
    await waitFor(() => expect(deltaCalls).toBe(1))

    // Advance past the 5s guard, then foreground again → a FRESH delta fires.
    await act(() => jest.advanceTimersByTime(6000))
    fireForeground()
    await waitFor(() => expect(deltaCalls).toBe(2))
    // Still empty-200 → still one cached page, no churn.
    await waitFor(() => {
      const d = qc.getQueryData(['conversation', 'srv_fg', 'c_fg']) as { pages: unknown[] }
      expect(d.pages).toHaveLength(1)
    })

    unmount()
    jest.useRealTimers()
  })

  it('two concurrent consumers of the same key share one in-flight delta', async () => {
    setActiveServers(['srv_dup'])
    let deltaCalls = 0
    handlers.srv_dup = () => {
      deltaCalls += 1
      return Promise.resolve(rawAnchoredPage('c_du', 3, 1, 4, { has_more_newer: false, next_after_index: null }))
    }
    metaHandlers.srv_dup = () => Promise.reject(new Error('no tail'))
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_dup', 'c_du'], warmTailCache('c_du'))

    // Two hook instances, same key, same client.
    await renderHook(
      () => {
        useConversation('srv_dup', 'c_du')
        useConversation('srv_dup', 'c_du')
      },
      { wrapper },
    )

    await waitFor(() => expect(deltaCalls).toBe(1))
  })
})

describe('useConversation — drain etag (item 3)', () => {
  beforeEach(() => __resetTriggerGuardForTests())

  it('(e) strips the mismatched hop and stops — no resetQueries, hop-1 kept, resumable', async () => {
    setActiveServers(['srv_etag'])
    const paths: string[] = []
    // Warm cache holds 0..2, so hop 1 asks for index 3 (the window is inclusive
    // of after_index). Two-hop backlog, but hop 2's etag differs.
    handlers.srv_etag = (path) => {
      paths.push(path)
      if (path.includes('after_index=3')) {
        // hop 1: 80 new (3..82), more newer, etag "A".
        return Promise.resolve(rawAnchoredPage('c_et', 3, 80, 243, { has_more_newer: true, next_after_index: 83, etag: '"A"' }))
      }
      // hop 2 (after_index=83): file changed → etag "B".
      return Promise.resolve(rawAnchoredPage('c_et', 83, 80, 243, { has_more_newer: true, next_after_index: 163, etag: '"B"' }))
    }
    metaHandlers.srv_etag = () => Promise.reject(new Error('no tail fetch expected'))
    const { qc, wrapper } = wrapperWithClient()
    const resetSpy = jest.spyOn(qc, 'resetQueries')
    qc.setQueryData(['conversation', 'srv_etag', 'c_et'], warmTailCache('c_et'))

    const { result } = await renderHook(() => useConversation('srv_etag', 'c_et'), { wrapper })

    // Two hops fire, then the drain stops (no 3rd hop for after_index=163).
    await waitFor(() => expect(paths.filter((p) => p.includes('after_index'))).toHaveLength(2))
    // hop-1 (indexes 3..82) stays merged: 3 (warm) + 80 = 83 messages.
    await waitFor(() => expect(result.current.data!.messages.length).toBe(83))
    // The mismatched hop-2 page was STRIPPED — the cache is back to hop-1's page count.
    // warm cache = 1 page; after hop-1 merge = 2 pages; hop-2 prepended then stripped = 2 pages.
    const cached = qc.getQueryData(['conversation', 'srv_etag', 'c_et']) as { pages: unknown[] }
    expect(cached.pages).toHaveLength(2)
    // NEVER discarded.
    expect(resetSpy).not.toHaveBeenCalled()
    // Still resumable: cursor exists (max index 82), so a future trigger can continue.
    expect(result.current.hasNewerPage).toBe(true)
  })

  it('(f) two drains with different etags because messages were appended between them → merge proceeds, NO discard', async () => {
    jest.useFakeTimers()
    setActiveServers(['srv_grow'])
    let hop = 0
    // Each single-hop drain returns a consistent etag within itself, but the two
    // drains differ (append between them). Neither should discard.
    handlers.srv_grow = () => {
      hop += 1
      if (hop === 1) return Promise.resolve(rawAnchoredPage('c_gr', 3, 1, 4, { has_more_newer: false, next_after_index: null, etag: '"A"' }))
      return Promise.resolve(rawAnchoredPage('c_gr', 4, 1, 5, { has_more_newer: false, next_after_index: null, etag: '"B"' }))
    }
    metaHandlers.srv_grow = () => Promise.reject(new Error('no tail fetch'))
    const { qc, wrapper } = wrapperWithClient()
    const resetSpy = jest.spyOn(qc, 'resetQueries')
    qc.setQueryData(['conversation', 'srv_grow', 'c_gr'], warmTailCache('c_gr'))

    // Same AppState capture pattern as the "fires a fresh delta" foreground test.
    const appStateHandlers: ((s: string) => void)[] = []
    jest.spyOn(AppState, 'addEventListener').mockImplementation((event, handler) => {
      if (event === 'change') appStateHandlers.push(handler as (s: string) => void)
      return { remove: jest.fn() } as never
    })
    const fireForeground = () => appStateHandlers.forEach((h) => h('active'))

    const { result } = await renderHook(() => useConversation('srv_grow', 'c_gr'), { wrapper })
    // Drain 1 merges index 3.
    await waitFor(() => expect(result.current.data!.messages.length).toBe(4))

    // Advance past the 5s guard, trigger a second drain via AppState foreground.
    await act(() => jest.advanceTimersByTime(6000))
    fireForeground()
    await waitFor(() => expect(result.current.data!.messages.length).toBe(5))
    // Different etag across drains must NOT discard.
    expect(resetSpy).not.toHaveBeenCalled()
    jest.useRealTimers()
  })
})

// The streamer answers `GET /api/conversations/:id` with 200 and zero messages
// when a managed session exists but its transcript does not yet — the window
// between spawning a session and its first turn (measured 0s–133s in
// production). Mobile caches that husk under the tail key for 7 days with every
// auto-refetch trigger disabled, and the delta drain can't rescue it: a husk
// carries no message_index, so deriveCursor returns undefined and the drain
// bails before its own empty-page handling ever runs. Without a reset the
// screen reads "no messages" forever on a conversation that has since filled in.
describe('useConversation — empty-200 husk in the cache', () => {
  beforeEach(() => __resetTriggerGuardForTests())

  it('refetches the tail on mount when the only cached page is a husk, and renders the real history', async () => {
    setActiveServers(['srv_husk'])
    let tailCalls = 0
    metaHandlers.srv_husk = () => {
      tailCalls += 1
      return Promise.resolve({
        status: 200,
        etag: `"v${tailCalls}"`,
        body: rawConversationPage('c_husk', ['a', 'b', 'c']),
      })
    }
    handlers.srv_husk = () =>
      Promise.reject(new Error('no after_index delta expected — a husk has no cursor'))
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_husk', 'c_husk'], {
      pages: [rawConversationPage('c_husk', [])],
      pageParams: [-1],
    })

    const { result } = await renderHook(() => useConversation('srv_husk', 'c_husk'), { wrapper })

    await waitFor(() => expect(result.current.data!.messages).toHaveLength(3))
    // Exactly one tail (-1) fetch: the reset, not a refetchOnMount storm.
    expect(tailCalls).toBe(1)
  })

  it('leaves a warm cache with real messages alone — the after_index delta still owns that path', async () => {
    setActiveServers(['srv_warm'])
    const paths: string[] = []
    handlers.srv_warm = (path) => {
      paths.push(path)
      return Promise.resolve(
        rawAnchoredPage('c_warm', 3, 1, 4, { has_more_newer: false, next_after_index: null }),
      )
    }
    metaHandlers.srv_warm = () =>
      Promise.reject(new Error('tail fetch must not fire — the cache is not a husk'))
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_warm', 'c_warm'], warmTailCache('c_warm'))

    const { result } = await renderHook(() => useConversation('srv_warm', 'c_warm'), { wrapper })

    await waitFor(() => expect(result.current.data!.messages).toHaveLength(4))
    expect(paths.filter((p) => p.includes('after_index=3'))).toHaveLength(1)
  })

  it('does not reset on a cold cache — undefined pages are not a husk', async () => {
    setActiveServers(['srv_cold'])
    let tailCalls = 0
    metaHandlers.srv_cold = () => {
      tailCalls += 1
      return Promise.resolve({
        status: 200,
        etag: '"v1"',
        body: rawConversationPage('c_cold', ['a', 'b']),
      })
    }
    handlers.srv_cold = () => Promise.reject(new Error('no delta expected on a cold load'))
    const { wrapper } = wrapperWithClient()

    const { result } = await renderHook(() => useConversation('srv_cold', 'c_cold'), { wrapper })

    await waitFor(() => expect(result.current.data!.messages).toHaveLength(2))
    // One ordinary first-page fetch, and no reset piled on top of it.
    await new Promise((r) => setTimeout(r, 50))
    expect(tailCalls).toBe(1)
  })

  it('a still-empty conversation refetches once per throttle window, never in a loop', async () => {
    jest.useFakeTimers()
    setActiveServers(['srv_still'])
    let tailCalls = 0
    metaHandlers.srv_still = () => {
      tailCalls += 1
      // Still no transcript: the server keeps answering with the husk.
      return Promise.resolve({ status: 200, etag: null, body: rawConversationPage('c_still', []) })
    }
    handlers.srv_still = () => Promise.reject(new Error('no delta expected — still a husk'))
    const { qc, wrapper } = wrapperWithClient()
    qc.setQueryData(['conversation', 'srv_still', 'c_still'], {
      pages: [rawConversationPage('c_still', [])],
      pageParams: [-1],
    })

    const { unmount } = await renderHook(() => useConversation('srv_still', 'c_still'), { wrapper })

    // Mount's reset fires once. The refetch returns another husk, which must not
    // feed back into another reset.
    await waitFor(() => expect(tailCalls).toBe(1))

    // WS flaps inside the 5s guard are swallowed.
    for (let i = 0; i < 5; i++) {
      statusListener?.('srv_still', 'connected')
      await act(() => jest.advanceTimersByTime(500))
    }
    expect(tailCalls).toBe(1)

    // Past the guard, a reconnect earns a fresh look — the transcript may exist now.
    await act(() => jest.advanceTimersByTime(6000))
    statusListener?.('srv_still', 'connected')
    await waitFor(() => expect(tailCalls).toBe(2))

    unmount()
    jest.useRealTimers()
  })

  it('a foreground after a cold load that returned the husk picks up the transcript', async () => {
    jest.useFakeTimers()
    setActiveServers(['srv_wake'])
    let tailCalls = 0
    metaHandlers.srv_wake = () => {
      tailCalls += 1
      return Promise.resolve({
        status: 200,
        etag: `"v${tailCalls}"`,
        // First load lands in the spawn→first-turn window; by the foreground the
        // provider has written the JSONL.
        body:
          tailCalls === 1
            ? rawConversationPage('c_wake', [])
            : rawConversationPage('c_wake', ['a', 'b', 'c']),
      })
    }
    handlers.srv_wake = () => Promise.reject(new Error('no delta expected from a husk'))

    // Same capture-and-never-restore approach as the delta foreground test above:
    // react-query's focusManager also subscribes to 'change', and the real
    // AppState.addEventListener throws in this environment.
    const appStateHandlers: ((s: string) => void)[] = []
    jest.spyOn(AppState, 'addEventListener').mockImplementation((event, handler) => {
      if (event === 'change') appStateHandlers.push(handler as (s: string) => void)
      return { remove: jest.fn() } as never
    })
    const fireForeground = () => appStateHandlers.forEach((h) => h('active'))

    const { wrapper } = wrapperWithClient()
    const { result, unmount } = await renderHook(() => useConversation('srv_wake', 'c_wake'), {
      wrapper,
    })

    await waitFor(() => expect(result.current.data!.messages).toHaveLength(0))
    expect(tailCalls).toBe(1)

    fireForeground()
    await waitFor(() => expect(result.current.data!.messages).toHaveLength(3))
    expect(tailCalls).toBe(2)

    unmount()
    jest.useRealTimers()
  })
})
