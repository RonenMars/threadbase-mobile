import React from 'react'
import { fireEvent } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useRouter } from 'expo-router'
import { ConversationList } from '@/components/conversation/ConversationList'
import { renderWithI18n } from '@/test-utils/render'
import type { MultiConversation } from '@/types/api'

const mockPush = jest.fn()

const conv = {
  id: 'c1',
  serverId: 'server-1',
  title: 'Socket work',
  lastActivity: new Date().toISOString(),
  messageCount: 3,
  matches: [{ field: 'content', snippet: 'the reconnect timeout was not cleared', highlights: [{ start: 4, end: 13 }] }],
} as unknown as MultiConversation

const renderSearch = (query: string, c: MultiConversation) =>
  renderWithI18n(
    <QueryClientProvider client={new QueryClient()}>
      <ConversationList
        conversations={[c]}
        onRefresh={jest.fn()}
        refreshing={false}
        onEndReached={jest.fn()}
        searchQuery={query}
        onSearchChange={jest.fn()}
        searchOpen
      />
    </QueryClientProvider>,
  )

beforeEach(() => {
  mockPush.mockClear()
  jest.mocked(useRouter).mockReturnValue({ push: mockPush } as never)
})

describe('ConversationList opening a search result', () => {
  it('opens a corrected result with the word the row contains', async () => {
    const { getByTestId } = await renderSearch('recnonect', conv)
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=server-1&search=reconnect')
  })

  it('opens a normal result with the typed text', async () => {
    const { getByTestId } = await renderSearch('reconnect', conv)
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=server-1&search=reconnect')
  })

  it('keeps the typed text when the streamer sent no highlights', async () => {
    const { getByTestId } = await renderSearch('recnonect', { ...conv, matches: undefined } as MultiConversation)
    await fireEvent.press(getByTestId('conversation-row-c1'))
    expect(mockPush).toHaveBeenCalledWith('/conversation/c1?server=server-1&search=recnonect')
  })
})
