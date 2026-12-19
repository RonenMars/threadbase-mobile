import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import React from 'react'
import { render } from '@testing-library/react-native'
import { ThemeProvider } from '@/contexts/ThemeContext'
import { EarlierRow } from '@/components/sessions/now/EarlierRow'
import type { MultiConversation, MultiSession } from '@/types/api'
import i18n from '@/test-utils/i18n-setup'

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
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
