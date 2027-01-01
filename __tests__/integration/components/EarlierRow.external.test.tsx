import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { fireEvent, render } from '@testing-library/react-native'
import { ThemeProvider } from '@/contexts/ThemeContext'
import { EarlierRow } from '@/components/sessions/now/EarlierRow'
import type { MultiConversation, MultiSession } from '@/types/api'
import i18n from '@/test-utils/i18n-setup'

const mockPush = jest.fn()
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
}))

const conv = (o: Partial<MultiConversation> = {}): MultiConversation => ({
  id: 'c1',
  serverId: 'srv-1',
  title: 'Earlier chat',
  projectPath: '/tmp/project',
  messageCount: 2,
  lastActivity: '2026-10-30T10:00:00.000Z',
  ...o,
})

const renderRow = (c: MultiConversation) =>
  render(
    <ThemeProvider>
      <EarlierRow
        item={{ kind: 'conversation', ms: Date.parse(c.lastActivity), item: c }}
        title={c.title}
      />
    </ThemeProvider>,
  )

beforeEach(async () => {
  await i18n.changeLanguage('en')
})

describe('EarlierRow — session', () => {
  it('names the turn of an External session on its dot', async () => {
    const session: MultiSession = {
      id: 'sess-1',
      serverId: 'srv-1',
      status: 'idle',
      ownership: 'external',
      processLiveness: 'alive',
      ptyAttached: false,
      subStatus: null,
      projectPath: '/tmp/project',
      projectName: 'project',
      lastOutput: '',
      elapsedMs: 1000,
      promptCount: 0,
      startedAt: '2026-10-30T10:00:00.000Z',
      externalTurn: {
        state: 'busy',
        updatedAt: '2026-12-01T00:00:00Z',
        source: 'claude-registry',
        confidence: 'inferred',
      },
    }
    const { getByLabelText } = await render(
      <QueryClientProvider client={new QueryClient()}>
        <ThemeProvider>
          <EarlierRow item={{ kind: 'session', ms: Date.parse(session.startedAt), item: session }} title="Earlier" />
        </ThemeProvider>
      </QueryClientProvider>,
    )
    expect(getByLabelText('External, working')).toBeTruthy()
  })
})

describe('EarlierRow — conversation', () => {
  it('shows no External badge on a live-outside conversation', async () => {
    const { queryByText, getByLabelText } = await renderRow(
      conv({ ownership: 'external', processLiveness: 'alive' }),
    )
    expect(queryByText('External')).toBeNull()
    expect(getByLabelText('External')).toBeTruthy()
  })

  it('renders as before without the fields', async () => {
    const { queryByText } = await renderRow(conv())
    expect(queryByText('External')).toBeNull()
  })
})

describe('EarlierRow — opening a search result', () => {
  const searched = (query: string) =>
    render(
      <ThemeProvider>
        <EarlierRow
          item={{
            kind: 'conversation',
            ms: 1,
            item: conv({
              matches: [{ field: 'content', snippet: 'the reconnect timeout was not cleared', highlights: [{ start: 4, end: 13 }] }],
            }),
          }}
          title="Earlier chat"
          highlight={query}
        />
      </ThemeProvider>,
    )

  beforeEach(() => mockPush.mockClear())

  it('opens a corrected result with the word the row contains', async () => {
    const { getByTestId } = await searched('recnonect')
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=srv-1&search=reconnect')
  })

  it('opens a normal result with the typed text', async () => {
    const { getByTestId } = await searched('reconnect')
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=srv-1&search=reconnect')
  })
})
