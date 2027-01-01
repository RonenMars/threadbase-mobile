import React from 'react'
import { StyleSheet, Text } from 'react-native'
import { I18nextProvider } from 'react-i18next'
import { fireEvent, waitFor } from '@testing-library/react-native'
import { NowList } from '@/components/sessions/now/NowList'
import type { MergedItem } from '@/components/sessions/now/mergedItems'
import { formatListTime } from '@/components/sessions/shared/formatListTime'
import { renderWithI18n } from '@/test-utils/render'
import { useServersStore } from '@/stores/servers'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { seedServerFailure } from '@/test-utils/serverFailure'
import { useViewPrefsStore } from '@/stores/viewPrefs'
import i18n from '@/test-utils/i18n-setup'
import type { MultiConversation, MultiSession } from '@/types/api'

const mockPush = jest.fn()
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: jest.fn() }),
  useLocalSearchParams: () => ({}),
  useGlobalSearchParams: () => ({}),
  usePathname: () => '/',
}))

jest.mock('@/hooks/useSessionActions', () => ({
  useSessionActions: () => ({
    stopSession: { mutate: jest.fn(), isPending: false },
    stopWhenIdle: { mutateAsync: jest.fn(), isPending: false },
    sendInput: { mutate: jest.fn(), isPending: false },
  }),
}))

const mockSetString = jest.fn()
jest.mock('expo-clipboard', () => ({ setStringAsync: (v: string) => mockSetString(v) }))

const NOW = Date.now()

// Fixtures are offsets from NOW, but the cards render their elapsed label against
// the clock at render time, so every second the suite spends between this line and
// an assertion moves the number it renders. That made `waiting 45s` arrive as
// `waiting 47s` on a loaded CI runner.
beforeAll(() => jest.spyOn(Date, 'now').mockReturnValue(NOW))
afterAll(() => jest.restoreAllMocks())

const session = (overrides: Partial<MultiSession>): MultiSession => ({
  id: 'sid',
  serverId: 'server-1',
  status: 'idle',
  ptyAttached: false,
  subStatus: null,
  projectPath: '/home/user/tb-mobile',
  projectName: 'tb-mobile',
  branch: 'main',
  lastOutput: '',
  elapsedMs: 1000,
  promptCount: 1,
  startedAt: new Date(NOW - 60_000).toISOString(),
  ...overrides,
})

const conversation = (overrides: Partial<MultiConversation>): MultiConversation => ({
  id: 'cid',
  serverId: 'server-1',
  title: 'tb-mobile',
  projectPath: '/home/user/tb-mobile',
  messageCount: 5,
  lastActivity: new Date(NOW - 120_000).toISOString(),
  ...overrides,
})

const asItem = (s: MultiSession, ms = NOW - 60_000): MergedItem => ({ kind: 'session', ms, item: s })
const asConv = (c: MultiConversation, ms = NOW - 120_000): MergedItem => ({ kind: 'conversation', ms, item: c })

function renderList(
  items: MergedItem[],
  order: 'state' | 'lastActivity' | 'projectName' = 'state',
  extra: Partial<React.ComponentProps<typeof NowList>> = {},
) {
  return renderWithI18n(
    <NowList
      items={items}
      order={order}
      refreshing={false}
      onRefresh={() => {}}
      searchQuery=""
      conversationsFromServer={false}
      onPromptsChanged={() => {}}
      {...extra}
    />,
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
})

describe('NowList', () => {
  it('asks for a refetch when a session opens a prompt, since session updates carry no pendingPrompts', async () => {
    const onPromptsChanged = jest.fn()
    const live = (hasOpenPrompt: boolean) =>
      asItem(session({ id: 'w', status: 'running', ptyAttached: true, lifecycle: 'attached', hasOpenPrompt }))
    const { rerender } = await renderList([live(false)], 'state', { onPromptsChanged })
    expect(onPromptsChanged).not.toHaveBeenCalled()
    await rerender(
      <I18nextProvider i18n={i18n}>
        <NowList items={[live(true)]} refreshing={false} onRefresh={() => {}} searchQuery="" conversationsFromServer={false} onPromptsChanged={onPromptsChanged} />
      </I18nextProvider>,
    )
    expect(onPromptsChanged).toHaveBeenCalledTimes(1)
  })

  it('orders by state: working, then needs you, then earlier — and a held session is never live', async () => {
    const waiting = session({ id: 'w', status: 'waiting_input', ptyAttached: true, lifecycle: 'attached', sessionName: 'Why sessions open in terminal view' })
    const running = session({ id: 'r', status: 'running', ptyAttached: true, lifecycle: 'attached', sessionName: 'Scan all worktrees for stale ones' })
    const held = session({ id: 'h', status: 'waiting_input', ptyAttached: false, lifecycle: 'resumable', sessionName: 'Report slow streamer requests' })
    const { getByText, getByTestId, queryByText } = await renderList([
      asItem(held, NOW - 10_000),
      asItem(running, NOW - 20_000),
      asItem(waiting, NOW - 30_000),
    ])

    const keys = (getByTestId('now-list-scroll').props.data as { key: string }[]).map((f) => f.key)
    expect(keys.indexOf('eyebrow-working')).toBeLessThan(keys.indexOf('session:server-1::r'))
    expect(keys.indexOf('session:server-1::r')).toBeLessThan(keys.indexOf('eyebrow-needsYou'))
    expect(keys.indexOf('eyebrow-needsYou')).toBeLessThan(keys.indexOf('session:server-1::w'))
    expect(getByText('NEEDS YOU · 1')).toBeTruthy()
    expect(getByText('WORKING · 1')).toBeTruthy()
    expect(getByText('LAST HOUR')).toBeTruthy()
    expect(getByTestId('session-row-w')).toBeTruthy()
    expect(getByTestId('session-row-r')).toBeTruthy()
    expect(getByTestId('first-session-card')).toBeTruthy()
    expect(getByText('Report slow streamer requests')).toBeTruthy()
    expect(queryByText('NEEDS YOU · 2')).toBeNull()
  })

  it('keeps command and identity titles inline in time order', async () => {
    const quiet = ['hi', 'hey', 'Ahoy', 'yo', 'git pull'].map((name, i) =>
      asConv(conversation({ id: `n${i}`, sessionName: name, title: name, branch: 'main' }), NOW - 1000 * (i + 1)),
    )
    const real = asConv(conversation({ id: 'real', sessionName: 'Fix the resume collision copy' }), NOW - 500)
    const { getByText, getAllByText, getByTestId } = await renderList([real, ...quiet])

    expect(getByTestId('conversation-row-real')).toBeTruthy()
    for (let i = 0; i < 5; i += 1) expect(getByTestId(`conversation-row-n${i}`)).toBeTruthy()
    expect(getAllByText('tb-mobile · main')).toHaveLength(4)
    expect(getByText('git pull')).toBeTruthy()
  })

  it('never folds command or identity titles out of the list', async () => {
    const quiet = ['hi', 'hey', 'Ahoy', 'yo', 'sup', 'hello'].map((name, i) =>
      asConv(conversation({ id: `n${i}`, sessionName: name, title: name }), NOW - 1000 * (i + 1)),
    )
    const real = asConv(conversation({ id: 'real', sessionName: 'Fix the resume collision copy' }), NOW - 3500)
    const { getByTestId, queryByTestId, queryByText } = await renderList([...quiet, real])

    expect(queryByText('6 quiet sessions · nothing was asked')).toBeNull()
    expect(queryByTestId('quiet-tail')).toBeNull()
    expect(getByTestId('conversation-row-real')).toBeTruthy()
    for (let i = 0; i < 6; i += 1) expect(getByTestId(`conversation-row-n${i}`)).toBeTruthy()
  })

  it('keeps Needs you above every server group when two servers are active', async () => {
    useServersStore.setState({
      activeServerIds: ['server-1', 'server-2'],
      displayedServerIds: ['server-1', 'server-2'],
      servers: {
        'server-1': { id: 'server-1', url: 'http://one', apiKey: 'k', label: 'MacBook Pro', isConnected: true, serverInfo: null, connectionError: null },
        'server-2': { id: 'server-2', url: 'http://two', apiKey: 'k', label: 'studio-linux', isConnected: true, serverInfo: null, connectionError: null },
      },
    })
    try {
      const waiting = session({ id: 'w', serverId: 'server-2', status: 'waiting_input', ptyAttached: true, lifecycle: 'attached', sessionName: 'Why sessions open in terminal view' })
      const older1 = asConv(conversation({ id: 'c1', serverId: 'server-1', sessionName: 'Report slow streamer requests' }), NOW - 5000)
      const older2 = asConv(conversation({ id: 'c2', serverId: 'server-2', sessionName: 'Nightly eval sweep, 200 prompts' }), NOW - 1000)
      const { getByTestId } = await renderList([older2, older1, asItem(waiting, NOW - 9000)])
      const keys = (getByTestId('now-list-scroll').props.data as { key: string }[]).map((f) => f.key)
      expect(keys.indexOf('eyebrow-needsYou')).toBeLessThan(keys.indexOf('server-server-1'))
      expect(keys.indexOf('server-server-1')).toBeLessThan(keys.indexOf('server-server-2'))
      expect(keys.indexOf('session:server-2::w')).toBeLessThan(keys.indexOf('server-server-1'))
    } finally {
      useServersStore.setState({ activeServerIds: [], displayedServerIds: [], servers: {} })
    }
  })

  it('drops the sections in Recent order but keeps live rows as cards', async () => {
    const waiting = session({ id: 'w', status: 'waiting_input', ptyAttached: true, lifecycle: 'attached', sessionName: 'Why sessions open in terminal view' })
    const { queryByText, getByTestId } = await renderList([asItem(waiting)], 'lastActivity')
    expect(queryByText('NEEDS YOU · 1')).toBeNull()
    expect(getByTestId('first-session-card')).toBeTruthy()
    expect(queryByText('Needs you')).toBeTruthy()
  })

  it('stamps a history row with the clock it was bucketed by', async () => {
    const eightDays = 8 * 86_400_000
    const startedAt = new Date(NOW - eightDays).toISOString()
    // No completedAt: activity is startedAt + elapsedMs, which reaches today.
    const old = session({ id: 'old', sessionName: 'Migrate the settings store to zustand', startedAt, elapsedMs: eightDays - 120_000 })
    const ms = NOW - 120_000
    const { getByText, queryByText } = await renderList([asItem(old, ms)])

    expect(getByText('LAST HOUR')).toBeTruthy()
    expect(queryByText('EARLIER')).toBeNull()
    expect(getByText(formatListTime(ms))).toBeTruthy()
    expect(queryByText(formatListTime(startedAt))).toBeNull()
  })

  it('scrolls the header with the rows and insets them by the chrome height', async () => {
    const real = asConv(conversation({ id: 'real', sessionName: 'Fix the resume collision copy' }))
    const { getByText, getByTestId } = await renderList([real], 'state', {
      topInset: 120,
      ListHeaderComponent: <Text>QUICK ACCESS</Text>,
    })
    expect(getByText('QUICK ACCESS')).toBeTruthy()
    const list = getByTestId('now-list-scroll')
    expect(StyleSheet.flatten(list.props.contentContainerStyle).paddingTop).toBe(120)
    expect(list.props.scrollIndicatorInsets).toEqual({ top: 120 })
  })

  it('keeps two rejected titles as plain quiet rows', async () => {
    const items = ['hi', 'hey'].map((name, i) => asConv(conversation({ id: `n${i}`, sessionName: name, title: name })))
    const { queryByTestId, getByTestId } = await renderList(items)
    expect(queryByTestId('quiet-tail')).toBeNull()
    expect(getByTestId('conversation-row-n0')).toBeTruthy()
  })

  it('renders a quiet conversation when projectPath is null', async () => {
    const ghost = conversation({ id: 'ghost', sessionName: 'hi', title: 'hi', branch: 'main' })
    Object.assign(ghost, { projectPath: null })
    const { getByTestId } = await renderList([asConv(ghost)])
    expect(getByTestId('conversation-row-ghost')).toBeTruthy()
  })

  it('sorts by project when a conversation has no projectPath', async () => {
    const ghost = conversation({ id: 'ghost', sessionName: 'Fix the resume collision copy' })
    Object.assign(ghost, { projectPath: null })
    const named = conversation({ id: 'named', sessionName: 'Scan all worktrees for stale ones' })
    const { getByTestId } = await renderList([asConv(ghost), asConv(named)], 'projectName')
    expect(getByTestId('conversation-row-ghost')).toBeTruthy()
    expect(getByTestId('conversation-row-named')).toBeTruthy()
  })

  it('renders a first-class cannot-resume row for a gone worktree', async () => {
    const gone = asConv(conversation({
      id: 'gone',
      sessionName: 'int-2026-09-12 · tb-streamer worktree',
      title: 'int-2026-09-12 · tb-streamer worktree',
      resumable: false,
      unavailableReason: 'worktree_removed',
    }))
    const { getByText, queryByTestId } = await renderList([gone])
    expect(getByText('Int-2026-09-12 · tb-streamer worktree')).toBeTruthy()
    expect(getByText("Worktree gone — can't resume")).toBeTruthy()
    expect(queryByTestId('quiet-tail')).toBeNull()
  })

  it('qualifies Needs you with how long the wait has lasted', async () => {
    const waiting = session({
      id: 'w',
      status: 'waiting_input',
      ptyAttached: true,
      lifecycle: 'attached',
      sessionName: 'Why sessions open in terminal view',
      statusUpdatedAt: new Date(NOW - 2 * 60_000).toISOString(),
    })
    const { getByText, queryByText } = await renderList([asItem(waiting)])
    expect(getByText('Needs you · waiting 2m')).toBeTruthy()
    expect(queryByText('waiting 22m')).toBeNull()
  })

  it('falls back to the JSONL tail when statusUpdatedAt is missing', async () => {
    const waiting = session({
      id: 'w',
      status: 'waiting_input',
      ptyAttached: true,
      lifecycle: 'attached',
      sessionName: 'Why sessions open in terminal view',
      activity: { state: 'quiet', lastEventAt: new Date(NOW - 45_000).toISOString(), source: 'jsonl' },
    })
    const { getByText } = await renderList([asItem(waiting)])
    expect(getByText('Needs you · waiting 45s')).toBeTruthy()
  })

  it('keeps live cards and shows history skeletons while a server is warming', async () => {
    const waiting = session({ id: 'w', status: 'waiting_input', ptyAttached: true, lifecycle: 'attached', sessionName: 'Why sessions open in terminal view' })
    const history = asConv(conversation({ id: 'old', sessionName: 'Fix the resume collision copy' }))
    useServersStore.setState({ activeServerIds: ['server-1'], displayedServerIds: ['server-1'] })
    useServerFetchStatusStore.getState().recordWarmingUp('server-1', 'startup')
    try {
      const { getByTestId, getAllByTestId, queryByTestId } = await renderList([asItem(waiting), history], 'state')
      expect(getByTestId('session-row-w')).toBeTruthy()
      expect(queryByTestId('conversation-row-old')).toBeNull()
      expect(getAllByTestId('history-skeleton', { includeHiddenElements: true })).toHaveLength(2)
    } finally {
      useServerFetchStatusStore.getState().reset()
      useServersStore.setState({ activeServerIds: [], displayedServerIds: [] })
    }
  })

  it('does not repeat a live waiting session as an earlier conversation row', async () => {
    const id = 'f67ed637-2e11-4591-ba72-3ad6331e85f0'
    const name = 'Check do we have an endpoint to kill a session'
    const waiting = session({
      id,
      conversationId: id,
      status: 'waiting_input',
      ptyAttached: true,
      lifecycle: 'attached',
      sessionName: name,
    })
    const transcript = conversation({ id, sessionName: name, title: name })
    const { getByTestId, queryByTestId, getByText, queryByText } = await renderList([
      asItem(waiting, NOW - 8 * 60_000),
      asConv(transcript, NOW - 6 * 60_000),
    ])

    expect(getByTestId(`session-row-${id}`)).toBeTruthy()
    expect(queryByTestId(`conversation-row-${id}`)).toBeNull()
    expect(getByText('NEEDS YOU · 1')).toBeTruthy()
    expect(queryByText('LAST HOUR')).toBeNull()
  })

  it('does not repeat a held session as a conversation row', async () => {
    const id = 'cc832dea-a40d-475d-917b-7aa74eb36313'
    const held = session({ id, conversationId: id, status: 'idle', ptyAttached: false, lifecycle: 'resumable', sessionName: 'Hi' })
    const transcript = conversation({ id, title: 'Identify which highlight library is used in this project' })
    const { getByTestId, queryByTestId } = await renderList([
      asItem(held, NOW - 60 * 60_000),
      asConv(transcript, NOW - 3 * 60 * 60_000),
    ])

    expect(getByTestId('first-session-card')).toBeTruthy()
    expect(queryByTestId(`conversation-row-${id}`)).toBeNull()
  })

  it('offers New session on an empty list', async () => {
    const onNewSession = jest.fn()
    const { getByTestId } = await renderList([], 'state', { onNewSession })
    expect(getByTestId('empty-state-action')).toBeTruthy()
  })

  it('puts a failure panel on a down server and keeps the other host healthy', async () => {
    useServersStore.setState({
      activeServerIds: ['server-1', 'server-2'],
      displayedServerIds: ['server-1', 'server-2'],
      servers: {
        'server-1': { id: 'server-1', url: 'http://one', apiKey: 'k', label: 'MacBook Pro', isConnected: true, serverInfo: null, connectionError: null },
        'server-2': { id: 'server-2', url: 'http://two', apiKey: 'k', label: 'studio-linux', isConnected: true, serverInfo: null, connectionError: null },
      },
    })
    seedServerFailure('server-1')
    try {
      const older1 = asConv(conversation({ id: 'c1', serverId: 'server-1', sessionName: 'Report slow streamer requests' }), NOW - 5000)
      const older2 = asConv(conversation({ id: 'c2', serverId: 'server-2', sessionName: 'Nightly eval sweep, 200 prompts' }), NOW - 1000)
      const { getByTestId, queryByTestId } = await renderList([older1, older2])
      expect(getByTestId('server-failure-server-1')).toBeTruthy()
      expect(getByTestId('server-header-retry-server-1')).toBeTruthy()
      expect(queryByTestId('server-failure-server-2')).toBeNull()
      expect(queryByTestId('server-offline-banner')).toBeNull()
      expect(getByTestId('conversation-row-c1')).toBeTruthy()
    } finally {
      useServerFetchStatusStore.getState().reset()
      useServersStore.setState({ activeServerIds: [], displayedServerIds: [], servers: {} })
    }
  })

  it('opens the recent day buckets, collapses the older ones, and expands one on press', async () => {
    const dayMs = 86_400_000
    const cHour = asConv(conversation({ id: 'chour', sessionName: 'Fix the resume collision copy' }), NOW - 1_000)
    const cWeekday = asConv(conversation({ id: 'cweekday', sessionName: 'Scan all worktrees for stale ones' }), NOW - 3 * dayMs)
    const cYear = asConv(conversation({ id: 'cyear', sessionName: 'Nightly eval sweep, 200 prompts' }), NOW - 400 * dayMs)
    const weekdayKey = `weekday-${new Date(NOW - 3 * dayMs).getDay()}`
    const yearKey = `year-${new Date(NOW - 400 * dayMs).getFullYear()}`
    try {
      const { getByText, getByTestId, queryByTestId } = await renderList([cHour, cWeekday, cYear])

      expect(getByText('LAST HOUR')).toBeTruthy()
      expect(getByTestId('conversation-row-chour')).toBeTruthy()

      expect(getByTestId(`day-bucket-${weekdayKey}`)).toBeTruthy()
      expect(getByText(yearKey.slice('year-'.length))).toBeTruthy()
      expect(queryByTestId('conversation-row-cweekday')).toBeNull()
      expect(queryByTestId('conversation-row-cyear')).toBeNull()

      fireEvent.press(getByTestId(`day-bucket-${weekdayKey}`))
      await waitFor(() => expect(getByTestId('conversation-row-cweekday')).toBeTruthy())
      fireEvent.press(getByTestId('day-bucket-lastHour'))
      await waitFor(() => expect(queryByTestId('conversation-row-chour')).toBeNull())
    } finally {
      useViewPrefsStore.setState({ dayBucketOpen: {} })
    }
  })

  it('does not paint per-server failure panels when every host is down', async () => {
    useServersStore.setState({
      activeServerIds: ['server-1', 'server-2'],
      displayedServerIds: ['server-1', 'server-2'],
      servers: {
        'server-1': { id: 'server-1', url: 'http://one', apiKey: 'k', label: 'MacBook Pro', isConnected: true, serverInfo: null, connectionError: null },
        'server-2': { id: 'server-2', url: 'http://two', apiKey: 'k', label: 'studio-linux', isConnected: true, serverInfo: null, connectionError: null },
      },
    })
    seedServerFailure('server-1')
    seedServerFailure('server-2')
    try {
      const older1 = asConv(conversation({ id: 'c1', serverId: 'server-1', sessionName: 'Report slow streamer requests' }), NOW - 5000)
      const older2 = asConv(conversation({ id: 'c2', serverId: 'server-2', sessionName: 'Nightly eval sweep, 200 prompts' }), NOW - 1000)
      const { getByTestId, queryByTestId } = await renderList([older1, older2])
      expect(queryByTestId('server-failure-server-1')).toBeNull()
      expect(queryByTestId('server-failure-server-2')).toBeNull()
      expect(getByTestId('conversation-row-c1')).toBeTruthy()
      expect(getByTestId('now-list-scroll')).toBeTruthy()
    } finally {
      useServerFetchStatusStore.getState().reset()
      useServersStore.setState({ activeServerIds: [], displayedServerIds: [], servers: {} })
    }
  })

  describe('with servers filtered out', () => {
    const twoServers = {
      'server-1': { id: 'server-1', url: 'http://one', apiKey: 'k', label: 'MacBook Pro', isConnected: true, serverInfo: null, connectionError: null },
      'server-2': { id: 'server-2', url: 'http://two', apiKey: 'k', label: 'studio-linux', isConnected: true, serverInfo: null, connectionError: null },
    }
    afterEach(() => {
      useServersStore.setState({ activeServerIds: [], displayedServerIds: [], servers: {} })
    })

    it('does not group by server when only one of two paired servers is shown', async () => {
      useServersStore.setState({ activeServerIds: ['server-1', 'server-2'], displayedServerIds: ['server-1'], servers: twoServers })
      const c1 = asConv(conversation({ id: 'c1', serverId: 'server-1', sessionName: 'Report slow streamer requests' }), NOW - 5000)
      const { getByTestId, queryByTestId } = await renderList([c1])
      const keys = (getByTestId('now-list-scroll').props.data as { key: string }[]).map((f) => f.key)
      expect(keys.some((k) => k.startsWith('server-'))).toBe(false)
      expect(queryByTestId('server-header-server-1')).toBeNull()
      expect(getByTestId('conversation-row-c1')).toBeTruthy()
    })

    it('shows a lone server header without a toggle when the other shown server has no rows', async () => {
      useServersStore.setState({ activeServerIds: ['server-1', 'server-2'], displayedServerIds: ['server-1', 'server-2'], servers: twoServers })
      const c1 = asConv(conversation({ id: 'c1', serverId: 'server-1', sessionName: 'Report slow streamer requests' }), NOW - 5000)
      const { getByTestId } = await renderList([c1])
      const header = (getByTestId('now-list-scroll').props.data as { key: string; collapsible?: boolean }[]).find((f) => f.key === 'server-server-1')
      expect(header?.collapsible).toBe(false)
      expect(getByTestId('conversation-row-c1')).toBeTruthy()
    })
  })

  describe('long press', () => {
    it('opens a reduced sheet on an alive external card: no managed End actions, Terminate offered', async () => {
      const external = session({ id: 'x', status: 'running', ownership: 'external', processLiveness: 'alive', sessionName: 'Outside CLI' })
      const { getByTestId, queryByTestId } = await renderList([asItem(external)])
      await fireEvent(getByTestId('first-session-card'), 'longPress')
      for (const id of ['open', 'copy-id', 'rename', 'favorite', 'terminate']) {
        expect(getByTestId(`session-action-${id}`)).toBeTruthy()
      }
      for (const id of ['when-done', 'force', 'delete']) {
        expect(queryByTestId(`session-action-${id}`)).toBeNull()
      }
    })

    it('offers no Terminate on an external row whose process is gone', async () => {
      const gone = session({ id: 'g', status: 'idle', ownership: 'external', processLiveness: 'gone', sessionName: 'Finished outside' })
      const { getByTestId, queryByTestId } = await renderList([asItem(gone)])
      await fireEvent(getByTestId('first-session-card'), 'longPress')
      expect(getByTestId('session-action-open')).toBeTruthy()
      expect(queryByTestId('session-action-terminate')).toBeNull()
    })

    it('copies the id from a history conversation sheet', async () => {
      mockSetString.mockClear()
      const { getByTestId, queryByTestId } = await renderList([asConv(conversation({ id: 'conv-42' }))])
      await fireEvent(getByTestId('conversation-row-conv-42'), 'longPress')
      expect(getByTestId('session-action-open')).toBeTruthy()
      expect(getByTestId('session-action-favorite')).toBeTruthy()
      expect(queryByTestId('session-action-rename')).toBeNull()
      expect(queryByTestId('session-action-terminate')).toBeNull()
      await fireEvent.press(getByTestId('session-action-copy-id'))
      expect(mockSetString).toHaveBeenCalledWith('conv-42')
      expect(queryByTestId('session-action-copy-id')).toBeNull()
    })
  })
})

describe('NowList opening a search result', () => {
  const found = (o: Partial<MultiConversation> = {}) =>
    conversation({
      id: 'c1',
      matches: [{ field: 'content', snippet: 'the reconnect timeout was not cleared', highlights: [{ start: 4, end: 13 }] }],
      ...o,
    })
  const search = (query: string, c: MultiConversation) =>
    renderList([asConv(c)], 'lastActivity', { searchQuery: query, conversationsFromServer: true })

  beforeEach(() => mockPush.mockClear())

  it('opens a corrected history row with the word the row contains', async () => {
    const { getByTestId } = await search('recnonect', found())
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=server-1&search=reconnect')
  })

  it('opens a normal history row with the typed text', async () => {
    const { getByTestId } = await search('reconnect', found())
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=server-1&search=reconnect')
  })

  it('opens a corrected cannot-resume row with the word the row contains', async () => {
    const { getByTestId } = await search('recnonect', found({ resumable: false, unavailableReason: 'worktree_removed' }))
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=server-1&search=reconnect')
  })

  it('opens a corrected row from the long-press sheet with the found word', async () => {
    const { getByTestId } = await search('recnonect', found())
    await fireEvent(getByTestId('conversation-row-c1'), 'longPress')
    await fireEvent.press(getByTestId('session-action-open'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=server-1&search=reconnect')
  })
})
