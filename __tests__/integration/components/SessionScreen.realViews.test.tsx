/**
 * The session screen with its real views: only HTTP and the WebSocket are fake.
 * The multiAgentSessions setting picks the view. With it on, a multi-agent
 * session opens as its conversation; with it off, a session is shown in the
 * terminal or the chat view.
 */
import React from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react-native'
import { useLocalSearchParams } from 'expo-router'
import { createWrapper } from '@/test-utils'
import type { PermissionWsMessage } from '@/types/api'

type Handler = (msg: PermissionWsMessage) => void
const mockHandlers: Record<string, Handler[]> = {}
const mockPost = jest.fn()
let mockSession: Record<string, string | number | boolean>

jest.mock('@/services/ws-client', () => {
  const client = {
    status: () => 'connected',
    send: jest.fn(),
    on: (type: string, handler: Handler) => {
      ;(mockHandlers[type] ??= []).push(handler)
      return () => {
        mockHandlers[type] = mockHandlers[type].filter((h) => h !== handler)
      }
    },
  }
  return {
    wsManager: {
      getClient: () => client,
      acquireSession: jest.fn(),
      releaseSession: jest.fn(),
      forceReconnect: jest.fn(),
      send: jest.fn(),
      status: () => 'connected',
      onStatusChange: () => () => {},
      onAnyStatusChange: () => () => {},
      reconnectAttempt: () => 0,
      onAnyReconnectAttempt: () => () => {},
    },
  }
})
jest.mock('@/services/api-client', () => {
  const detail = (id: string) => ({
    meta: { id, project_name: 'site', project_path: '/work/site', last_updated_at: '2026-12-06T00:00:00Z', message_count: 1 },
    messages: [{ message_index: 0, uuid: 'u0', role: 'user', timestamp: '2026-12-06T00:00:00Z', text: `turn of ${id}` }],
    message_pagination: { total: 1, before_index: -1, from_index: 0, has_more_older: false, next_before_index: null },
  })
  const read = (path: string) => {
    const conversation = /^\/api\/conversations\/([^/?]+)/.exec(path)
    if (conversation) return Promise.resolve(detail(conversation[1]))
    if (/\/api\/sessions\/sess-1$/.test(path)) return Promise.resolve(mockSession)
    return Promise.reject(new Error(`no mock for ${path}`))
  }
  return {
    ...jest.requireActual('@/services/api-client'),
    getRunState: () => Promise.resolve(null),
    createApiForServer: () => ({
      get: read,
      getWithMeta: async (path: string) => ({ status: 200, etag: null, body: await read(path) }),
      post: (...args: [string, object]) => mockPost(...args),
    }),
  }
})

// eslint-disable-next-line import/first
import SessionDetailScreen from '@/app/session/[id]'
// eslint-disable-next-line import/first
import { useServersStore } from '@/stores/servers'
// eslint-disable-next-line import/first
import { useSettingsStore } from '@/stores/settings'

const gate: PermissionWsMessage = {
  type: 'permission',
  sessionId: 'sess-1',
  prompt: 'Is this spec right?',
  options: [{ index: 1, label: 'Approve' }, { index: 2, label: 'Request changes', acceptsNote: true }],
  contentKey: 'ck-1',
  gateId: 'gate-1',
}

beforeEach(() => {
  for (const type of Object.keys(mockHandlers)) delete mockHandlers[type]
  mockPost.mockReset().mockResolvedValue({ ok: true })
  ;(useLocalSearchParams as jest.Mock).mockReturnValue({ id: 'sess-1', server: 'srv1' })
  useServersStore.setState({
    servers: {
      srv1: { id: 'srv1', url: 'http://stub', apiKey: 'k', isConnected: true, connectionError: null, serverInfo: null },
    },
    activeServerIds: ['srv1'],
  })
})
afterEach(async () => {
  await cleanup()
  useSettingsStore.setState({ multiAgentSessions: false, sessionView: 'chat' })
})

it.each([
  ['on: the multi-agent conversation', true, 'chat', 'multi-agent-conversation'],
  ['off: the terminal view', false, 'terminal', 'terminal-output-region'],
  ['off: the chat view', false, 'chat', 'live-conversation-list'],
] as const)('sends the note with the option, setting %s', async (_, multiAgentSessions, sessionView, surface) => {
  useSettingsStore.setState({ multiAgentSessions, sessionView })
  mockSession = {
    id: 'sess-1',
    status: 'waiting_input',
    ptyAttached: !multiAgentSessions,
    multiAgent: true,
    conversationId: 'sess-1',
    projectPath: '/work/site',
    promptCount: 1,
    elapsedMs: 0,
  }
  const view = await render(<SessionDetailScreen />, { wrapper: createWrapper() })
  await waitFor(() => expect(view.getByTestId(surface)).toBeTruthy())
  await waitFor(() => expect(mockHandlers.permission?.length).toBeGreaterThan(0))
  await act(async () => {
    for (const handler of mockHandlers.permission) handler(gate)
  })

  await fireEvent.press(await waitFor(() => view.getByText('Request changes')))
  await fireEvent.changeText(view.getByTestId('question-note-input'), 'shorter')
  await act(async () => {
    await fireEvent.press(within(view.getByTestId('question-card')).getByLabelText('Send'))
  })

  expect(mockPost.mock.calls).toEqual([
    ['/api/sessions/sess-1/permission/answer', { contentKey: 'ck-1', gateId: 'gate-1', optionIndex: 1, text: 'shorter' }],
  ])
})

it('shows a resumed session its own turns, not those of the conversation it resumed', async () => {
  useSettingsStore.setState({ multiAgentSessions: true })
  mockSession = {
    id: 'sess-1',
    status: 'waiting_input',
    ptyAttached: false,
    multiAgent: true,
    conversationId: 'conv-old',
    projectPath: '/work/site',
    promptCount: 1,
    elapsedMs: 0,
  }
  const view = await render(<SessionDetailScreen />, { wrapper: createWrapper() })
  await waitFor(() => expect(view.getByText('turn of sess-1')).toBeTruthy())
  // The view learns conversationId only once the session has loaded, so let that settle.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100))
  })
  expect(view.getByText('turn of sess-1')).toBeTruthy()
  expect(view.queryByText('turn of conv-old')).toBeNull()
})
