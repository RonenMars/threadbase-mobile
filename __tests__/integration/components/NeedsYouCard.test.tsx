import React from 'react'
import { fireEvent, screen } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRouter } from 'expo-router'
import { NeedsYouCard } from '@/components/sessions/now/NeedsYouCard'
import { renderWithI18n } from '@/test-utils/render'
import type { MultiSession, Prompt } from '@/types/api'

jest.mock('@/hooks/useSessionActions', () => ({
  useSessionActions: () => ({
    stopSession: { mutateAsync: jest.fn(), isPending: false },
    stopWhenIdle: { mutateAsync: jest.fn(), isPending: false },
  }),
}))

jest.mock('@/components/sessions/shared/SessionQuestionModal', () => {
  const { Text } = require('react-native')
  return { SessionQuestionModal: () => <Text>question-modal</Text> }
})

const CLEAR_HINT = '\x1b[?25l\rnew task? /clear to save 165.2k tokens ·\x1b[?25h'

const openPrompt = {
  promptId: 'p1',
  revision: 1,
  state: 'open',
  questions: [{ questionId: 'q1', text: 'Run the migration?', inputMode: 'single', options: [], allowOther: false, secret: false }],
} as unknown as Prompt

const session = (overrides: Partial<MultiSession> = {}): MultiSession => ({
  id: 'sid',
  serverId: 'server-1',
  status: 'waiting_input',
  ptyAttached: true,
  lifecycle: 'attached',
  subStatus: null,
  projectPath: '/home/user/tb-mobile',
  projectName: 'tb-mobile',
  branch: 'main',
  lastOutput: CLEAR_HINT,
  elapsedMs: 1000,
  promptCount: 1,
  startedAt: new Date().toISOString(),
  ...overrides,
})

function renderCard(s: MultiSession) {
  return renderWithI18n(
    <QueryClientProvider client={new QueryClient()}>
      <NeedsYouCard session={s} title="Fix login redirect" onPromptsChanged={jest.fn()} />
    </QueryClientProvider>,
  )
}

describe('NeedsYouCard mono line', () => {
  it('shows no terminal noise when the streamer says no question is open', async () => {
    await renderCard(session({ hasOpenPrompt: false }))
    expect(screen.queryByText(/clear to save/)).toBeNull()
  })

  it('shows the open question text instead of the terminal tail', async () => {
    await renderCard(session({ hasOpenPrompt: true, pendingPrompts: [openPrompt] }))
    expect(screen.getByText('Run the migration?')).toBeTruthy()
    expect(screen.getByTestId('question-bar-sid')).toBeTruthy()
    expect(screen.queryByText(/clear to save/)).toBeNull()
  })

  it('falls back to the terminal tail while a prompt is open but its text has not arrived', async () => {
    await renderCard(session({ hasOpenPrompt: true, pendingPrompts: [], lastOutput: 'Allow this edit? (y/n)' }))
    expect(screen.getByText('Allow this edit? (y/n)')).toBeTruthy()
    expect(screen.getByTestId('tail-bar-sid')).toBeTruthy()
    expect(screen.queryByTestId('question-bar-sid')).toBeNull()
  })

  it('shows nothing on an older streamer that omits hasOpenPrompt', async () => {
    await renderCard(session({ hasOpenPrompt: undefined, lastOutput: 'Allow this edit? (y/n)' }))
    expect(screen.queryByText('Allow this edit? (y/n)')).toBeNull()
  })

  it('does not show the last assistant reply for a finished turn as if it were a question', async () => {
    await renderCard(session({ hasOpenPrompt: false, lastMessageText: 'Pushed the fix.', lastMessageRole: 'assistant' }))
    expect(screen.queryByText('Pushed the fix.')).toBeNull()
    expect(screen.queryByTestId('question-bar-sid')).toBeNull()
  })

  it('keeps the question bar out of the card button: a button inside a button is invalid DOM on web (#1738)', async () => {
    await renderCard(session({ hasOpenPrompt: true, pendingPrompts: [openPrompt] }))
    const buttonAncestors: string[] = []
    for (let n = screen.getByTestId('question-bar-sid').parent; n; n = n.parent) {
      if (n.props?.accessibilityRole === 'button') buttonAncestors.push(String(n.props.testID ?? n.type))
    }
    expect(buttonAncestors).toEqual([])
  })

  it('opens the session from the title, the question bar and the Open footer', async () => {
    const push = jest.fn()
    ;(useRouter as jest.Mock).mockReturnValue({ push })
    await renderCard(session({ hasOpenPrompt: true, pendingPrompts: [openPrompt] }))
    await fireEvent.press(screen.getByTestId('session-row-sid'))
    await fireEvent.press(screen.getByTestId('question-bar-sid'))
    await fireEvent.press(screen.getByText('Open'))
    expect(push).toHaveBeenCalledTimes(3)
  })

  it('opens the answers on a long press of the question', async () => {
    await renderCard(session({ hasOpenPrompt: true, pendingPrompts: [openPrompt] }))
    expect(screen.queryByText('question-modal')).toBeNull()
    await fireEvent(screen.getByTestId('question-bar-sid'), 'longPress')
    expect(screen.getByText('question-modal')).toBeTruthy()
  })
})
