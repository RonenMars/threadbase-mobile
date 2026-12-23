import React from 'react'
import { act, fireEvent, waitFor } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StartApprovals } from '@/components/sessions/now/StartApprovalCard'
import { ThemeProvider } from '@/contexts/ThemeContext'
import { renderWithI18n } from '@/test-utils/render'
import type { StartRequest } from '@/services/run-requests'

const mockList = jest.fn()
const mockAnswer = jest.fn()
const mockPush = jest.fn()
const mockServer = { label: 'Laptop', isConnected: true, serverInfo: { flows: false, devicesDurable: true }, deviceToken: 'paired' }
jest.mock('@/services/api-client', () => ({
  listRunRequests: () => mockList(),
  answerRunRequest: (...args: string[]) => mockAnswer(...args),
}))
jest.mock('@/services/ws-client', () => ({ wsManager: { onAll: () => () => {} } }))
jest.mock('@/stores/servers', () => ({
  useServersStore: (select: (state: unknown) => unknown) => select({ servers: { s1: mockServer }, activeServerIds: ['s1'], displayedServerIds: ['s1'] }),
}))
jest.mock('expo-router', () => ({ useIsFocused: () => true, useRouter: () => ({ push: mockPush }) }))

const instructions = 'Review every change. '.repeat(90)
function request(requestId: string, lifetime: number): StartRequest {
  return {
    requestId, status: 'awaiting_approval', expiresAt: Date.now() + lifetime,
    flow: { name: 'review' }, projectPath: '/demo', message: requestId,
    definition: { name: 'review', steps: [{ id: 'a', label: 'Review', role: 'worker', kind: 'agent', instructions }] },
  }
}

async function renderRequests(...rows: StartRequest[]) {
  mockList.mockResolvedValue(rows)
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })
  const view = await renderWithI18n(
    <QueryClientProvider client={client}>
      <ThemeProvider><StartApprovals /></ThemeProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => view.getByTestId('start-approval-first'))
  return view
}

beforeEach(() => {
  jest.clearAllMocks()
  mockServer.deviceToken = 'paired'
})

it('shows oldest first and the full submitted instructions, then opens the approved session', async () => {
  const view = await renderRequests(request('second', 90000), request('first', 60000))
  expect(view.getAllByTestId(/^start-approval-/).map(v => v.props.testID)).toEqual(['start-approval-first', 'start-approval-second'])
  expect(view.getAllByText('worker')).toHaveLength(2)
  expect(view.getAllByText(instructions.trim())).toHaveLength(2)
  mockAnswer.mockResolvedValue({ status: 'started', sessionId: 'started' })
  mockList.mockResolvedValue([])
  await fireEvent.press(view.getByTestId('run-approve-first'))
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/session/started?server=s1'))
  expect(mockAnswer).toHaveBeenCalledWith('s1', 'first', 'approve')
})

it('removes the refused card', async () => {
  const view = await renderRequests(request('first', 60000))
  mockList.mockResolvedValue([])
  mockAnswer.mockResolvedValue({ status: 'refused' })
  await fireEvent.press(view.getByTestId('run-refuse-first'))
  await waitFor(() => expect(view.queryByTestId('start-approval-first')).toBeNull())
  expect(mockAnswer).toHaveBeenCalledWith('s1', 'first', 'refuse')
  expect(mockPush).not.toHaveBeenCalled()
})

it('requires pairing for both answers', async () => {
  mockServer.deviceToken = ''
  const view = await renderRequests(request('first', 60000))
  view.getByText(/Pair this device/)
  for (const choice of ['approve', 'refuse']) {
    const button = view.getByTestId(`run-${choice}-first`)
    expect(button).toBeDisabled()
    await fireEvent.press(button)
  }
  expect(mockAnswer).not.toHaveBeenCalled()
})

it('expires a visible request without a new server event', async () => {
  jest.useFakeTimers()
  try {
    const view = await renderRequests(request('first', 60000))
    await act(async () => { jest.advanceTimersByTime(60001) })
    expect(view.queryByTestId('start-approval-first')).toBeNull()
  } finally {
    jest.useRealTimers()
  }
})
