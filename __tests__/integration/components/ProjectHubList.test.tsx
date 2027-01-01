import React from 'react'
import { fireEvent, waitFor } from '@testing-library/react-native'
import { useRouter } from 'expo-router'
import { ProjectHubList } from '@/components/sessions/hub/ProjectHubList'
import type { MultiProjectSummary } from '@/hooks/useProjectSummaries'
import { renderWithI18n } from '@/test-utils/render'
import { useServersStore } from '@/stores/servers'
import { useServerFetchStatusStore } from '@/stores/serverFetchStatus'
import { seedServerFailure } from '@/test-utils/serverFailure'
import i18n from '@/test-utils/i18n-setup'
import type { MultiConversation, MultiSession, ServerConfig } from '@/types/api'

let mockSearchFetching = false
jest.mock('use-debounce', () => ({
  useDebounce: <T,>(value: T): [T] => [value],
}))

const mockSearch = jest.fn(() => ({ data: undefined as { conversations: MultiConversation[] } | undefined }))
jest.mock('@/hooks/useConversations', () => ({
  useConversationSearch: () => ({ ...mockSearch(), isFetching: mockSearchFetching }),
}))

jest.mock('@/hooks/useProjectConversations', () => ({
  useProjectConversations: () => ({ conversations: [], isLoading: false }),
}))

const NOW = Date.now()
const DAY = 86_400_000

function summary(name: string, ageMs: number): MultiProjectSummary {
  return {
    serverId: 'srv-1',
    path: `/home/user/${name}`,
    name,
    conversationCount: 4,
    lastActivity: new Date(NOW - ageMs).toISOString(),
  }
}

const liveSession: MultiSession = {
  id: 'live',
  serverId: 'srv-1',
  status: 'running',
  ptyAttached: true,
  lifecycle: 'attached',
  subStatus: null,
  projectPath: '/home/user/live-app',
  projectName: 'live-app',
  lastOutput: '',
  elapsedMs: 1000,
  promptCount: 1,
  startedAt: new Date(NOW - 60_000).toISOString(),
}

function server(id: string, label: string): ServerConfig {
  return { id, url: `http://${id}`, apiKey: 'k', label, isConnected: true, serverInfo: null, connectionError: null }
}

function renderHub(
  sessions: MultiSession[],
  summaries: MultiProjectSummary[],
  extra: { isBackgroundRefreshing?: boolean } = {},
) {
  return renderWithI18n(
    <ProjectHubList
      sessions={sessions}
      summaries={summaries}
      sortBy="lastActivity"
      sortOrder="desc"
      refreshing={false}
      onRefresh={() => {}}
      searchOpen={false}
      searchQuery=""
      {...extra}
    />,
  )
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
  useServersStore.setState({
    activeServerIds: ['srv-1'],
    displayedServerIds: ['srv-1'],
    servers: { 'srv-1': server('srv-1', 'MacBook Pro') },
  })
})

afterEach(() => {
  useServerFetchStatusStore.getState().reset()
  useServersStore.setState({ activeServerIds: [], displayedServerIds: [], servers: {} })
})

describe('ProjectHubList tiers', () => {
  it('splits projects into ACTIVE, RECENT and a collapsed OLDER tail, and expands on Show', async () => {
    const { getByText, getByTestId, queryByTestId } = await renderHub(
      [liveSession],
      [summary('fresh', DAY), summary('old-one', 40 * DAY), summary('old-two', 90 * DAY)],
    )
    expect(getByText('ACTIVE · 1')).toBeTruthy()
    expect(getByText('RECENT')).toBeTruthy()
    expect(getByText('OLDER · 2')).toBeTruthy()
    expect(getByText('Show')).toBeTruthy()
    // Collapsed means not rendered at all, not folded into anything.
    expect(queryByTestId('hub-project-old-one')).toBeNull()
    expect(queryByTestId('hub-project-old-two')).toBeNull()

    fireEvent.press(getByTestId('hub-older-toggle-all'))
    await waitFor(() => expect(getByTestId('hub-project-old-one')).toBeTruthy())
    expect(getByText('Hide')).toBeTruthy()
    expect(getByTestId('hub-project-old-two')).toBeTruthy()

    fireEvent.press(getByTestId('hub-older-toggle-all'))
    await waitFor(() => expect(queryByTestId('hub-project-old-one')).toBeNull())
  })

  it('shows the tail as cards when there is nothing above it to fold under', async () => {
    const { getByTestId, queryByText } = await renderHub([], [summary('old-one', 40 * DAY)])
    expect(getByTestId('hub-project-old-one')).toBeTruthy()
    expect(queryByText('Show')).toBeNull()
  })

})

describe('ProjectHubList refresh indicators', () => {
  it('shows the refresh scanner on server title rows when multiple servers are visible', async () => {
    useServersStore.setState({
      activeServerIds: ['srv-1', 'srv-2'],
      displayedServerIds: ['srv-1', 'srv-2'],
      servers: {
        'srv-1': server('srv-1', 'MacBook Pro'),
        'srv-2': server('srv-2', 'studio-linux'),
      },
    })

    const { getByTestId } = await renderHub(
      [liveSession],
      [
        summary('fresh', DAY),
        { ...summary('other', DAY), serverId: 'srv-2', path: '/home/user/other', name: 'other' },
      ],
      { isBackgroundRefreshing: true },
    )

    expect(getByTestId('server-header-refreshing-srv-1')).toBeTruthy()
    expect(getByTestId('server-header-refreshing-srv-2')).toBeTruthy()
  })
})

describe('ProjectHubList server failure', () => {
  it('shows a section failure panel for one down host', async () => {
    useServersStore.setState({
      activeServerIds: ['srv-1', 'srv-2'],
      displayedServerIds: ['srv-1', 'srv-2'],
      servers: {
        'srv-1': server('srv-1', 'MacBook Pro'),
        'srv-2': server('srv-2', 'studio-linux'),
      },
    })
    seedServerFailure('srv-2')
    const { getByTestId, queryByTestId } = await renderHub(
      [liveSession],
      [
        summary('fresh', DAY),
        { ...summary('other', DAY), serverId: 'srv-2', path: '/home/user/other', name: 'other' },
      ],
    )
    expect(getByTestId('server-failure-srv-2')).toBeTruthy()
    expect(getByTestId('server-header-retry-srv-2')).toBeTruthy()
    expect(queryByTestId('server-failure-srv-1')).toBeNull()
  })

  it('does not paint per-server failure panels when every host is down', async () => {
    useServersStore.setState({
      activeServerIds: ['srv-1', 'srv-2'],
      displayedServerIds: ['srv-1', 'srv-2'],
      servers: {
        'srv-1': server('srv-1', 'MacBook Pro'),
        'srv-2': server('srv-2', 'studio-linux'),
      },
    })
    seedServerFailure('srv-1')
    seedServerFailure('srv-2')
    const { getByTestId, queryByTestId } = await renderHub(
      [liveSession],
      [
        summary('fresh', DAY),
        { ...summary('other', DAY), serverId: 'srv-2', path: '/home/user/other', name: 'other' },
      ],
    )
    expect(queryByTestId('server-failure-srv-1')).toBeNull()
    expect(queryByTestId('server-failure-srv-2')).toBeNull()
    expect(getByTestId('hub-project-fresh')).toBeTruthy()
  })

  it('renders no section for a server the filter hides', async () => {
    useServersStore.setState({
      activeServerIds: ['srv-1', 'srv-2', 'srv-3'],
      displayedServerIds: ['srv-1', 'srv-3'],
      servers: { 'srv-1': server('srv-1', 'MacBook Pro'), 'srv-2': server('srv-2', 'Proda'), 'srv-3': server('srv-3', 'Home') },
    })
    const { getByTestId, queryByTestId } = await renderHub([liveSession], [summary('fresh', DAY)])
    expect(getByTestId('server-header-srv-1')).toBeTruthy()
    expect(getByTestId('server-header-srv-3')).toBeTruthy()
    expect(queryByTestId('server-header-srv-2')).toBeNull()
  })
})

describe('ProjectHubList External turn', () => {
  it('names the turn on a search result', async () => {
    const external: MultiSession = {
      ...liveSession,
      status: 'idle',
      ptyAttached: false,
      lifecycle: 'detached',
      ownership: 'external',
      processLiveness: 'alive',
      externalTurn: {
        state: 'busy',
        updatedAt: '2026-12-01T00:00:00Z',
        source: 'claude-registry',
        confidence: 'inferred',
      },
    }
    const { getByLabelText } = await renderWithI18n(
      <ProjectHubList
        sessions={[external]}
        summaries={[]}
        sortBy="lastActivity"
        sortOrder="desc"
        refreshing={false}
        onRefresh={() => {}}
        searchOpen
        searchQuery="live-app"
      />,
    )
    await waitFor(() => expect(getByLabelText('External, working')).toBeTruthy())
  })
})

describe('ProjectHubList search', () => {
  it('shows the searching animation while in flight, then "No results"', async () => {
    const hub = () => (
      <ProjectHubList sessions={[]} summaries={[]} sortBy="lastActivity" sortOrder="desc" refreshing={false} onRefresh={() => {}} searchOpen searchQuery="wombat" />
    )
    mockSearchFetching = true
    const r = await renderWithI18n(hub())
    expect(r.getByTestId('searching-animation')).toBeTruthy()
    expect(r.queryByText('No results')).toBeNull()
    mockSearchFetching = false
    await r.rerender(hub())
    await waitFor(() => expect(r.getByText('No results')).toBeTruthy())
  })
})

describe('ProjectHubList opening a search result', () => {
  const corrected = {
    id: 'c1',
    serverId: 'srv-1',
    projectPath: '/home/user/app',
    projectName: 'app',
    title: 'Socket work',
    messageCount: 4,
    lastActivity: new Date(NOW - DAY).toISOString(),
    matches: [{ field: 'content', snippet: 'the reconnect timeout was not cleared', highlights: [{ start: 4, end: 13 }] }],
  } as MultiConversation

  const renderSearch = (query: string, conv: MultiConversation) => {
    mockSearch.mockReturnValue({ data: { conversations: [conv] } })
    return renderWithI18n(
      <ProjectHubList
        sessions={[]}
        summaries={[]}
        sortBy="lastActivity"
        sortOrder="desc"
        refreshing={false}
        onRefresh={() => {}}
        searchOpen
        searchQuery={query}
      />,
    )
  }

  const mockPush = jest.fn()
  beforeEach(() => {
    mockPush.mockClear()
    jest.mocked(useRouter).mockReturnValue({ push: mockPush } as never)
  })

  it('opens a corrected result with the word the row contains', async () => {
    const { getByTestId } = await renderSearch('recnonect', corrected)
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=srv-1&search=reconnect')
  })

  it('opens a normal result with the typed text', async () => {
    const { getByTestId } = await renderSearch('reconnect', corrected)
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=srv-1&search=reconnect')
  })

  it('keeps the typed text for a row from a streamer that sends no highlights', async () => {
    const { getByTestId } = await renderSearch('recnonect', { ...corrected, matches: undefined })
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=srv-1&search=recnonect')
  })

  it('opens a corrected result from the long-press sheet with the found word', async () => {
    const { getByTestId, getByText } = await renderSearch('recnonect', corrected)
    await fireEvent(getByTestId('conversation-row-c1'), 'longPress')
    await fireEvent.press(getByText('Open session'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=srv-1&search=reconnect')
  })
})
