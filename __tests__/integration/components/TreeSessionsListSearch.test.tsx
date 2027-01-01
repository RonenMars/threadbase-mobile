import React from 'react'
import { act, fireEvent } from '@testing-library/react-native'
import { useRouter } from 'expo-router'
import { TreeSessionsList } from '@/components/sessions/tree/TreeSessionsList'
import { renderWithI18n } from '@/test-utils/render'
import i18n from '@/test-utils/i18n-setup'
import type { MultiConversation, MultiSession } from '@/types/api'

jest.mock('use-debounce', () => ({
  useDebounce: <T,>(value: T): [T] => [value],
}))

const mockSearch = jest.fn()
jest.mock('@/hooks/useConversations', () => ({
  useConversationSearch: () => mockSearch(),
}))

function session(id: string): MultiSession {
  return {
    id,
    serverId: 'srv-1',
    status: 'idle',
    ptyAttached: false,
    lifecycle: 'attached',
    subStatus: null,
    projectPath: '/home/user/needle',
    projectName: 'needle',
    lastOutput: '',
    elapsedMs: 1000,
    promptCount: 1,
    startedAt: new Date().toISOString(),
  }
}

function conversation(id: string): MultiConversation {
  return {
    id,
    serverId: 'srv-1',
    projectPath: '/home/user/needle',
    projectName: 'needle',
    messageCount: 3,
    lastActivity: new Date().toISOString(),
    preview: 'hello',
  } as MultiConversation
}

beforeEach(async () => {
  await i18n.changeLanguage('en')
})

it('renders pluralised, translated search section headers', async () => {
  mockSearch.mockReturnValue({ data: { conversations: [conversation('c1')] } })
  const { getByText } = await renderWithI18n(
    <TreeSessionsList
      sessions={[session('s1'), session('s2')]}
      summaries={[]}
      refreshing={false}
      onRefresh={() => {}}
      searchOpen
      searchQuery="needle"
    />,
  )
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 400))
  })
  expect(getByText('Conversations · 1 result')).toBeTruthy()
  expect(getByText('Sessions · 2 results')).toBeTruthy()
})

it('shows the searching animation, not "No results", while the request is in flight', async () => {
  mockSearch.mockReturnValue({ data: undefined, isFetching: true })
  const r = await renderWithI18n(
    <TreeSessionsList sessions={[]} summaries={[]} refreshing={false} onRefresh={() => {}} searchOpen searchQuery="wombat" />,
  )
  expect(r.getByTestId('searching-animation')).toBeTruthy()
  expect(r.queryByText('No results')).toBeNull()
})

describe('opening a search result', () => {
  const mockPush = jest.fn()
  beforeEach(() => {
    mockPush.mockClear()
    jest.mocked(useRouter).mockReturnValue({ push: mockPush } as never)
  })

  const renderSearch = (query: string, c: MultiConversation) => {
    mockSearch.mockReturnValue({ data: { conversations: [c] } })
    return renderWithI18n(
      <TreeSessionsList
        sessions={[]}
        summaries={[]}
        refreshing={false}
        onRefresh={() => {}}
        searchOpen
        searchQuery={query}
      />,
    )
  }

  const corrected = {
    ...conversation('c1'),
    matches: [{ field: 'content', snippet: 'the reconnect timeout was not cleared', highlights: [{ start: 4, end: 13 }] }],
  } as MultiConversation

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

  it('opens a corrected result from the long-press sheet with the found word', async () => {
    const { getByTestId, getByText } = await renderSearch('recnonect', corrected)
    await fireEvent(getByTestId('conversation-row-c1'), 'longPress')
    await fireEvent.press(getByText('Open session'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=srv-1&search=reconnect')
  })
})
