/**
 * "Resume" on a conversation that last ran a flow asks for the flow, with that
 * one selected, and starts a multi-agent session on the same conversation. Every
 * other conversation keeps the terminal resume.
 */
import React from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useLocalSearchParams, useRouter } from 'expo-router'
import ConversationDetailScreen from '@/app/conversation/[id]'
import NewSessionScreen from '@/app/session/new'
import { useServersStore } from '@/stores/servers'
import { useSettingsStore } from '@/stores/settings'

const CONV_ID = 'conv-flow'
let mockFlow: { name: string; version: string | null } | undefined
const mockPost = jest.fn()

function mockDetail() {
  return {
    meta: {
      id: CONV_ID,
      project_name: 'site',
      project_path: '/work/site',
      last_updated_at: '2026-06-10T11:00:00Z',
      message_count: 1,
      resumable: true,
      ...(mockFlow && { flow: mockFlow }),
    },
    messages: [{ message_index: 0, uuid: 'u0', role: 'user', timestamp: '2026-06-10T10:00:00Z', text: 'hello' }],
    message_pagination: { total: 1, before_index: -1, from_index: 0, has_more_older: false, next_before_index: null },
  }
}

jest.mock('@/services/api-client', () => ({
  ...jest.requireActual('@/services/api-client'),
  getFlows: () =>
    Promise.resolve([
      { name: 'default', steps: [{ id: 'work' }] },
      { name: 'fix-website', steps: [{ id: 'spec' }, { id: 'fix' }] },
    ]),
  createApiForServer: () => ({
    get: (path: string) =>
      path.includes('/api/sessions/') ? Promise.reject(new Error('no session')) : Promise.resolve(mockDetail()),
    getWithMeta: () => Promise.resolve({ status: 200, etag: null, body: mockDetail() }),
    post: mockPost,
  }),
}))

let qc: QueryClient
const mockReplace = jest.fn()

beforeEach(() => {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  mockPost.mockReset().mockReturnValue(new Promise(() => {}))
  mockReplace.mockReset()
  mockFlow = { name: 'fix-website', version: '1' }
  useSettingsStore.setState({ multiAgentSessions: true })
  useServersStore.setState({
    servers: {
      srv1: {
        id: 'srv1', url: 'http://stub', apiKey: 'k', label: 'SRV1', isConnected: true,
        serverInfo: { flows: true }, connectionError: null,
      },
    },
    activeServerIds: ['srv1'],
    displayedServerIds: ['srv1'],
  } as never)
  ;(useRouter as jest.Mock).mockReturnValue({
    push: jest.fn(), replace: mockReplace, back: jest.fn(), navigate: jest.fn(), canGoBack: () => true,
  })
  ;(useLocalSearchParams as jest.Mock).mockReturnValue({ id: CONV_ID, server: 'srv1' })
})

afterEach(() => {
  qc.clear()
  useSettingsStore.setState({ multiAgentSessions: false })
})

async function pressResume() {
  const view = await render(
    <QueryClientProvider client={qc}><ConversationDetailScreen /></QueryClientProvider>,
  )
  await fireEvent.press(await waitFor(() => view.getByTestId('resume-button')))
  return view
}

it('preselects the flow the conversation last ran and starts on that conversation', async () => {
  const view = await pressResume()
  await waitFor(() =>
    expect(view.getByTestId('flow-option-fix-website').props.accessibilityState.selected).toBe(true))
  await fireEvent.press(view.getByTestId('flow-start'))

  expect(mockPost).not.toHaveBeenCalled()
  const target = mockReplace.mock.calls[0][0] as string
  const query = new URLSearchParams(target.split('?')[1])
  expect(target.startsWith('/session/new?')).toBe(true)
  expect(Object.fromEntries(query)).toEqual({
    server: 'srv1',
    path: '/work/site',
    projectName: 'site',
    flow: 'fix-website',
    conversationId: CONV_ID,
    idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
  })
})

it('resumes in a terminal when the conversation never ran a flow', async () => {
  mockFlow = undefined
  const view = await pressResume()
  await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(1))
  expect(view.queryByTestId('flow-start')).toBeNull()
})

it('asks the server for the flow on that conversation, then opens the session it answers with', async () => {
  const view = await pressResume()
  await waitFor(() =>
    expect(view.getByTestId('flow-option-fix-website').props.accessibilityState.selected).toBe(true))
  await fireEvent.press(view.getByTestId('flow-start'))
  const params = Object.fromEntries(new URLSearchParams((mockReplace.mock.calls[0][0] as string).split('?')[1]))
  await cleanup()

  mockReplace.mockReset()
  mockPost.mockResolvedValue({ id: 'sess-new', conversationId: CONV_ID, multiAgent: true, status: 'waiting_input' })
  ;(useLocalSearchParams as jest.Mock).mockReturnValue(params)
  await render(<QueryClientProvider client={qc}><NewSessionScreen /></QueryClientProvider>)

  await waitFor(() => expect(mockReplace).toHaveBeenCalledTimes(1))
  expect(mockPost).toHaveBeenCalledTimes(1)
  expect(mockPost.mock.calls[0][0]).toBe('/api/sessions/start')
  expect(mockPost.mock.calls[0][1]).toEqual({
    path: '/work/site',
    projectName: 'site',
    flow: 'fix-website',
    conversationId: CONV_ID,
    idempotencyKey: params.idempotencyKey,
  })
  expect(mockReplace.mock.calls[0][0]).toContain('/session/sess-new')
})
