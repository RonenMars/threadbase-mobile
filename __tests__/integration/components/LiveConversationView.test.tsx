/**
 * LiveConversationView — bubble chat view behavior.
 *
 * Guards two regressions from PR #148:
 *  - Bug 2: a message the user sends must appear in the bubble list
 *    immediately (optimistic echo), not only after the JSONL round-trips
 *    back over the WebSocket.
 */
import React from 'react'
import { Alert, Keyboard, StyleSheet } from 'react-native'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import { NetworkError } from '@/services/api-client'
import { useIsFocused } from 'expo-router'
import { LiveConversationView } from '@/components/conversation/LiveConversationView'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createWrapper } from '@/test-utils'
import { useServersStore } from '@/stores/servers'
import { usePendingSendsStore } from '@/stores/pendingSends'
import { useAttachmentDraftsStore } from '@/stores/attachmentDrafts'
import AsyncStorage from '@react-native-async-storage/async-storage'
import type { Message, Prompt, Session } from '@/types/api'

// The global mock is a no-op; pending sends persist, so a reload test needs real reads.
jest.mock('@react-native-async-storage/async-storage', () => {
  const items = new Map<string, string>()
  return {
    __esModule: true,
    default: {
      getItem: async (k: string) => items.get(k) ?? null,
      setItem: async (k: string, v: string) => { items.set(k, v) },
      removeItem: async (k: string) => { items.delete(k) },
      clear: async () => { items.clear() },
      getAllKeys: async () => [...items.keys()],
      multiGet: async (ks: string[]) => ks.map((k) => [k, items.get(k) ?? null]),
      multiSet: async (kvs: [string, string][]) => { kvs.forEach(([k, v]) => items.set(k, v)) },
      multiRemove: async (ks: string[]) => { ks.forEach((k) => items.delete(k)) },
    },
  }
})

const mockMutate = jest.fn()
const mockMutateAsync = jest.fn(async (payload: string): Promise<{ ok: boolean; promptCount?: number } | undefined> => {
  mockMutate(payload, {})
  return undefined
})
const mockSendKeysAsync = jest.fn(async (_keys: string) => ({ ok: true }))
// Settled state of the send mutation, read during render for the inline
// composer error. Mutable so a test can stand in for "the last send failed".
let mockSendInputState: { isError: boolean; error: Error | null } = { isError: false, error: null }
const mockRawKeyMutate = jest.fn()

// MessageItem has no stable per-message testID exposing its text (only row-level
// testIDs for the last/search-anchor rows), so render order can't be asserted
// against the real component. Mock it to surface the first text block directly.
jest.mock('@/components/conversation/MessageItem', () => ({
  MessageItem: ({ message, queued }: { message: Message; queued?: boolean }) => {
    const { Text: RNText } = jest.requireActual('react-native')
    const textBlock = message.content.find((b: { type: string }) => b.type === 'text') as
      | { type: 'text'; text: string }
      | undefined
    if (!textBlock) return null
    return (
      <>
        <RNText testID="message-text">{textBlock.text}</RNText>
        {queued ? <RNText testID="message-queued">queued</RNText> : null}
      </>
    )
  },
}))

let mockHistorical: Message[] = []
let mockLive: Message[] = []
let mockPtyLines: string[] = []
let mockHistoryLoading = false
// Backward paging, as react-query reports it. The page fetch resolves only
// when a test says so, to stand in for a slow server.
let mockHasNextPage = false
const mockFetchNextPage = jest.fn(() => new Promise<void>(() => {}))
let mockSessionStatus = 'waiting_input'
let mockInputNotSubmitted: { promptCount: number; at: string } | null | undefined

const mockUseConversationOpts: { current: { drainEnabled?: boolean } | undefined } = { current: undefined }

jest.mock('@/hooks/useConversations', () => ({
  useConversation: (_serverId: string, _id: string, opts?: { drainEnabled?: boolean }) => {
    mockUseConversationOpts.current = opts
    return {
      data: { messages: mockHistorical },
      isLoading: mockHistoryLoading,
      fetchNextPage: mockFetchNextPage,
      hasNextPage: mockHasNextPage,
      isFetchingNextPage: false,
    }
  },
}))

jest.mock('@/hooks/useConversationStream', () => ({
  useConversationStream: () => ({ liveMessages: mockLive }),
}))

// respondToQuestion's error state is read during render (to tell a closed
// question from a real send failure), not just inside a callback, so the mock
// has to carry the whole mutation rather than only what the send path touches.
jest.mock('@/hooks/useSessionActions', () => ({
  useSessionActions: () => ({
    sendInput: {
      mutate: mockMutate,
      mutateAsync: mockMutateAsync,
      ...mockSendInputState,
    },
    sendKeys: { mutate: jest.fn(), mutateAsync: mockSendKeysAsync },
    sendRawKey: { mutate: mockRawKeyMutate, isPending: false, error: null },
    respondToQuestion: { mutate: jest.fn(), mutateAsync: jest.fn(), isError: false, error: null },
    answerPermission: { mutate: jest.fn(), mutateAsync: jest.fn(), isError: false, error: null },
    answerPrompt: { mutate: jest.fn(), mutateAsync: jest.fn(), isError: false, error: null },
  }),
}))

// The composer guards sends on a connected WS client. Report connected so the
// send path runs under test. send() is called by useTerminalStream.
const mockOnStatusChange = jest.fn((_serverId: string, _listener: (s: string) => void) => jest.fn())
// Captured per event type so a test can drive useActiveQuestion's real
// reducer (question open → answered → ghost) instead of mocking its output.
const wsHandlers: Record<string, ((msg: unknown) => void)[]> = {}
function dispatchWs(event: string, msg: unknown) {
  ;(wsHandlers[event] ?? []).forEach((handler) => handler(msg))
}
jest.mock('@/services/ws-client', () => ({
  wsManager: {
    getClient: () => ({
      status: () => 'connected',
      send: jest.fn(),
      on: (event: string, handler: (msg: unknown) => void) => {
        wsHandlers[event] = [...(wsHandlers[event] ?? []), handler]
        return () => {
          wsHandlers[event] = (wsHandlers[event] ?? []).filter((h) => h !== handler)
        }
      },
    }),
    onAnyStatusChange: jest.fn(() => jest.fn()),
    onStatusChange: (serverId: string, listener: (s: string) => void) => mockOnStatusChange(serverId, listener),
    forceReconnect: jest.fn(),
  },
}))

jest.mock('@/hooks/useSession', () => ({
  useSessionDetail: () => ({ data: { status: mockSessionStatus, inputNotSubmitted: mockInputNotSubmitted } }),
}))

jest.mock('@/hooks/useTerminalStream', () => ({
  useTerminalStream: () => ({ lines: mockPtyLines, isStreaming: false }),
}))

// useComposerState imports expo-speech-recognition at module load time; mock it
// here (not just in jest.setup.js) so Jest hoisting intercepts before require.
jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    requestPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }),
    getPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }),
    start: jest.fn(),
    stop: jest.fn(),
  },
  useSpeechRecognitionEvent: jest.fn(),
}))

type KeyboardHandler = { onStart?: () => void; onEnd?: (e: { height: number }) => void }
// The component registers keyboard worklets; hold the last one so a test can
// play the animation's start and end.
let mockKeyboardHandler: KeyboardHandler | null = null
jest.mock('react-native-keyboard-controller', () => ({
  useKeyboardHandler: (handler: KeyboardHandler) => { mockKeyboardHandler = handler },
  KeyboardProvider: ({ children }: { children: unknown }) => children,
  KeyboardAwareScrollView: ({ children }: { children: unknown }) => children,
  KeyboardAvoidingView: ({ children }: { children: unknown }) => children,
  useReanimatedKeyboardAnimation: () => ({ height: { value: 0 }, progress: { value: 0 } }),
  useKeyboardState: (selector?: (s: { isVisible: boolean; height: number }) => unknown) => {
    const state = { isVisible: false, height: 0 }
    return selector ? selector(state) : state
  },
}))

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({ children }: { children: unknown }) => children,
  SafeAreaView: ({ children }: { children: unknown }) => children,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}))

// useComposerState deps not already covered by jest.setup.js
jest.mock('@/stores/drafts', () => {
  const store = (sel: (s: { setDraft: jest.Mock; clearDraft: jest.Mock; hydrate: jest.Mock; getDraft: jest.Mock }) => unknown) =>
    sel({ setDraft: jest.fn(), clearDraft: jest.fn(), hydrate: jest.fn().mockResolvedValue(undefined), getDraft: jest.fn().mockReturnValue(null) })
  store.getState = () => ({ getDraft: jest.fn().mockReturnValue(null) })
  return { useDraftsStore: store }
})
jest.mock('@/stores/settings', () => ({
  useSettingsStore: () => ({ autoNameFromMessage: false }),
}))
jest.mock('@/stores/sessionNames', () => ({
  useSessionNamesStore: (sel: (s: { getName: () => undefined }) => unknown) =>
    sel({ getName: () => undefined }),
}))
jest.mock('@/hooks/useSessionName', () => ({
  useRenameSession: () => ({ mutate: jest.fn() }),
}))
jest.mock('@/hooks/useVoiceInput', () => ({
  useVoiceInput: () => ({ listening: false, start: jest.fn(), stop: jest.fn() }),
}))

afterEach(() => {
  for (const key of Object.keys(wsHandlers)) {
    delete wsHandlers[key]
  }
  mockSendInputState = { isError: false, error: null }
  mockHasNextPage = false
  mockFetchNextPage.mockClear()
  mockInputNotSubmitted = undefined
  usePendingSendsStore.setState({ byKey: {} })
})

async function renderView(onPreferRawTerminal?: () => void) {
  return await render(
    <LiveConversationView
      serverId="srv1"
      sessionId="sess1"
      conversationId="conv1"
      onPreferRawTerminal={onPreferRawTerminal}
    />,
    { wrapper: createWrapper() },
  )
}

// The list's scrollToEnd and the keyboard handler both come from jest.setup's
// mocks: one records what scrolled, the other lets a test play the keyboard
// animation's start and end.
const { __scrollToEndMock: scrollToEndMock, __propsByTestId: listPropsByTestId } = jest.requireMock(
  '@shopify/flash-list',
) as {
  __scrollToEndMock: jest.Mock
  __propsByTestId: Record<string, { renderItem?: (info: { item: Message }) => React.ReactNode } | undefined>
}
// FlashList is mocked, so drive the FAB the way the real list does: a scroll
// event whose distance-from-bottom is past the threshold.
const SCROLLED_UP = {
  nativeEvent: { contentOffset: { y: 0 }, contentSize: { height: 5000 }, layoutMeasurement: { height: 800 } },
}
const AT_BOTTOM = {
  nativeEvent: { contentOffset: { y: 4200 }, contentSize: { height: 5000 }, layoutMeasurement: { height: 800 } },
}

const QUESTION_MESSAGE = {
  type: 'question' as const,
  sessionId: 'sess1',
  toolUseId: 'q1',
  questions: [
    {
      question: 'Which approach?',
      header: 'Choose one',
      multiSelect: false,
      options: [
        { label: 'Option A', description: '' },
        { label: 'Option B', description: '' },
      ],
    },
  ],
}

describe('LiveConversationView — optimistic sent message', () => {
  beforeEach(() => {
    mockMutate.mockClear()
    mockMutateAsync.mockClear()
    mockOnStatusChange.mockClear()
    mockHistorical = []
    mockLive = []
    mockPtyLines = []
    mockHistoryLoading = false
    mockSessionStatus = 'waiting_input'
  })

  it('subscribes to WS reconnect so a status flip missed while backgrounded is resynced', async () => {
    // Regression: session_update is a fire-once WS push. If the app is
    // backgrounded when the server emits it, the frame is lost and the
    // thinking bubble stays stuck forever unless something resyncs on
    // reconnect. Assert the reconnect listener is wired up.
    await renderView()

    expect(mockOnStatusChange).toHaveBeenCalledWith('srv1', expect.any(Function))
  })

  it('shows live PTY output when there are no conversation messages yet', async () => {
    // Fresh / waiting_input session: no JSONL → no historical/live messages,
    // but the PTY is streaming. The chat must not be blank.
    mockHistorical = []
    mockLive = []
    mockPtyLines = ['Scanning project...', 'Found 12 apps']

    await renderView()

    expect(screen.getByText('Scanning project...')).toBeTruthy()
    expect(screen.getByText('Found 12 apps')).toBeTruthy()
  })

  it('offers a jump-to-latest once the user has scrolled away from the tail', async () => {
    mockHistorical = [
      { id: 'history-1', uuid: 'history-1', role: 'assistant', content: [{ type: 'text', text: 'Earlier message' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]

    await renderView()
    const messageList = screen.getByTestId('live-conversation-list')

    expect(messageList).toBeTruthy()
    expect(messageList!.props.onScroll).toEqual(expect.any(Function))
    await act(async () => messageList!.props.onScroll(SCROLLED_UP))

    expect(screen.getByTestId('chat-jump-to-latest')).toBeTruthy()

    await act(async () => messageList!.props.onScroll(AT_BOTTOM))
    expect(screen.queryByTestId('chat-jump-to-latest')).toBeNull()
  })

  // Regression: the view used to swap maintainVisibleContentPosition to
  // `{ disabled: true }` on scroll-begin-drag. flash-list's checkBounds only
  // clears its sticky pendingAutoscrollToBottom flag while the threshold is
  // set, so disabling it latched that flag `true` and the next `data` change
  // fired scrollToEnd — the user could not scroll up past the last message.
  it('keeps bottom-anchoring enabled while the user is scrolled up', async () => {
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    await act(async () => list!.props.onScroll(SCROLLED_UP))

    expect(list!.props.maintainVisibleContentPosition).toMatchObject({
      autoscrollToBottomThreshold: 0.2,
      startRenderingFromBottom: true,
    })
    expect(list!.props.maintainVisibleContentPosition.disabled).toBeFalsy()
  })

  // RN's default ('never') spends the first tap on dismissing the keyboard, so a
  // question card in the footer needed two taps while the user was typing.
  it('lets transcript controls take the first tap while the keyboard is up', async () => {
    await renderView()
    expect(screen.getByTestId('live-conversation-list')!.props.keyboardShouldPersistTaps).toBe('handled')
  })

  // The keyboard changes layout; the list decides position. Before this, every
  // keyboardDidShow / keyboardDidChangeFrame fired an unconditional scrollToEnd,
  // so opening the keyboard — or, on iOS, closing it — yanked a reader who had
  // scrolled up back to the newest message.
  describe('keyboard movement and scroll position', () => {
    async function moveKeyboard(height: number) {
      const handler = mockKeyboardHandler
      await act(async () => {
        handler?.onStart?.()
        handler?.onEnd?.({ height })
      })
    }

    it('carries a reader who was at the end when the keyboard opens', async () => {
      await renderView()
      const list = screen.getByTestId('live-conversation-list')
      await act(async () => list!.props.onScroll(AT_BOTTOM))
      scrollToEndMock.mockClear()

      await moveKeyboard(300)
      expect(scrollToEndMock).toHaveBeenCalled()
    })

    it('leaves a reader who scrolled up where they are', async () => {
      await renderView()
      const list = screen.getByTestId('live-conversation-list')
      await act(async () => list!.props.onScroll(SCROLLED_UP))
      scrollToEndMock.mockClear()

      await moveKeyboard(300)
      expect(scrollToEndMock).not.toHaveBeenCalled()
    })

    it('does not scroll when the keyboard hides', async () => {
      await renderView()
      const list = screen.getByTestId('live-conversation-list')
      await act(async () => list!.props.onScroll(AT_BOTTOM))
      scrollToEndMock.mockClear()

      await moveKeyboard(0)
      expect(scrollToEndMock).not.toHaveBeenCalled()
    })

    // The lift shrinks the viewport while the keyboard animates, so a follower
    // reads as scrolled-away by the time it settles. The verdict has to come
    // from onStart.
    it('decides before the viewport shrinks, not after', async () => {
      await renderView()
      const list = screen.getByTestId('live-conversation-list')
      await act(async () => list!.props.onScroll(AT_BOTTOM))
      scrollToEndMock.mockClear()
      const handler = mockKeyboardHandler

      await act(async () => handler?.onStart?.())
      await act(async () => list!.props.onScroll(SCROLLED_UP))
      await act(async () => handler?.onEnd?.({ height: 300 }))

      expect(scrollToEndMock).toHaveBeenCalled()
    })

    it('subscribes to no RN keyboard events', async () => {
      const addListener = jest.spyOn(Keyboard, 'addListener')
      await renderView()
      expect(addListener).not.toHaveBeenCalledWith('keyboardDidShow', expect.any(Function))
      expect(addListener).not.toHaveBeenCalledWith('keyboardDidChangeFrame', expect.any(Function))
      addListener.mockRestore()
    })
  })

  it('pins to the true bottom on first load until the user drags', async () => {
    mockHistorical = [
      { id: 'history-1', uuid: 'history-1', role: 'assistant', content: [{ type: 'text', text: 'Earlier message' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    expect(list!.props.onContentSizeChange).toEqual(expect.any(Function))
    expect(list!.props.onScrollBeginDrag).toEqual(expect.any(Function))
  })

  // Regression: on web, wheel / trackpad / scrollbar never fire
  // onScrollBeginDrag. The first-load pin then answered every content-size
  // change with scrollToEnd and yanked an idle chat back to the tail.
  it('stops pinning after a scroll-away that is not a drag', async () => {
    mockHistorical = [
      { id: 'history-1', uuid: 'history-1', role: 'assistant', content: [{ type: 'text', text: 'Earlier message' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    await act(async () => list!.props.onScroll(AT_BOTTOM))
    scrollToEndMock.mockClear()
    await act(async () => list!.props.onScroll(SCROLLED_UP))
    await act(async () => list!.props.onContentSizeChange(400, 5600))
    expect(scrollToEndMock).not.toHaveBeenCalled()
  })

  // Regression: flash-list runs its autoscroll-to-bottom check on every `data`
  // identity change. The FAB flips ~100pt from the tail, inside the 0.2-viewport
  // autoscroll zone, so a fresh array on that re-render snapped the reader back.
  it('keeps the list data identity when a scroll re-renders the view', async () => {
    mockHistorical = [
      { id: 'history-1', uuid: 'history-1', role: 'assistant', content: [{ type: 'text', text: 'Earlier message' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    await renderView()
    const before = screen.getByTestId('live-conversation-list').props.data

    await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))

    expect(screen.getByTestId('chat-jump-to-latest')).toBeTruthy()
    expect(screen.getByTestId('live-conversation-list').props.data).toBe(before)
  })

  // Regression: every row shared one height average, so ~60pt tool/reasoning
  // rows above a long answer were placed at ~1,200pt. Measuring them as the
  // reader scrolled up shrank the content below their offset and iOS bounced
  // them back to the tail. Measured on device, 2026-09-12.
  it('estimates row heights per message shape with a 2000pt draw runway', async () => {
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    expect(list.props.getItemType({ id: 't', role: 'assistant', content: [{ type: 'tool_use', id: 'x', name: 'Read', input: {} }] })).toBe('tool')
    expect(list.props.getItemType({ id: 'a', role: 'assistant', content: [{ type: 'text', text: 'hi' }] })).toBe('assistant')
    expect(list.props.drawDistance).toBe(2000)
  })

  it('shows the sent message in the bubbles immediately, before any WS echo', async () => {
    await renderView()

    const input = screen.getByTestId('chat-message-input')
    await fireEvent.changeText(input, 'hello there')
    await fireEvent.press(screen.getByTestId('chat-send-button'))

    // It still fires the send mutation with the typed text as the payload…
    expect(mockMutate).toHaveBeenCalledWith({ input: 'hello there', clientMessageId: expect.any(String) }, expect.anything())
    // …and the user's text shows up right away as a bubble, with no live echo.
    expect(screen.getByText('hello there')).toBeTruthy()
    expect(input.props.value).toBe('')
  })

  it('scrolls a reader who had scrolled up back to the end when they send', async () => {
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    await act(async () => list!.props.onScrollBeginDrag())
    await act(async () => list!.props.onScroll(SCROLLED_UP))
    scrollToEndMock.mockClear()

    await fireEvent.changeText(screen.getByTestId('chat-message-input'), 'hello there')
    await fireEvent.press(screen.getByTestId('chat-send-button'))

    expect(scrollToEndMock).toHaveBeenCalled()
    expect(screen.queryByTestId('chat-jump-to-latest')).toBeNull()
  })

  describe('new response badge', () => {
    async function finishTurn(view: Awaited<ReturnType<typeof renderView>>) {
      mockSessionStatus = 'waiting_input'
      await view.rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />)
    }

    it('marks the jump control when a turn ends while the reader is scrolled up', async () => {
      mockSessionStatus = 'running'
      const view = await renderView()
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      expect(screen.queryByTestId('chat-new-response-badge')).toBeNull()

      await finishTurn(view)
      expect(screen.getByTestId('chat-new-response-badge')).toBeTruthy()

      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(AT_BOTTOM))
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      expect(screen.getByTestId('chat-jump-to-latest')).toBeTruthy()
      expect(screen.queryByTestId('chat-new-response-badge')).toBeNull()
    })

    function reply(id: string, timestamp: string, content: Message['content']): Message {
      return { id, uuid: id, role: 'assistant', content, timestamp, is_sidechain: false, parent_uuid: null }
    }
    const rerenderView = (view: Awaited<ReturnType<typeof renderView>>) =>
      view.rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />)

    it('counts only the agent replies that landed after the reader scrolled away', async () => {
      mockSessionStatus = 'running'
      mockLive = [reply('seen', '2026-11-23T01:00:00.000Z', [{ type: 'text', text: 'already read' }])]
      const view = await renderView()
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))

      mockLive = [
        ...mockLive,
        reply('r1', '2026-11-23T01:01:00.000Z', [{ type: 'text', text: 'first' }]),
        reply('tool', '2026-11-23T01:02:00.000Z', [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }]),
        reply('r2', '2026-11-23T01:03:00.000Z', [{ type: 'text', text: 'second' }]),
      ]
      await rerenderView(view)
      await finishTurn(view)

      expect(screen.getByTestId('chat-new-response-badge')).toHaveTextContent('2 new responses')
    })

    it('reads "New response" for one reply, and for a turn that ended on tool calls alone', async () => {
      mockSessionStatus = 'running'
      mockLive = [reply('seen', '2026-11-23T01:00:00.000Z', [{ type: 'text', text: 'already read' }])]
      const view = await renderView()
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))

      mockLive = [...mockLive, reply('tool', '2026-11-23T01:01:00.000Z', [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }])]
      await rerenderView(view)
      await finishTurn(view)
      expect(screen.getByTestId('chat-new-response-badge')).toHaveTextContent('New response')
    })

    it('keeps counting from where the reader left when more scroll events fire while away', async () => {
      mockSessionStatus = 'running'
      mockLive = [reply('seen', '2026-11-23T01:00:00.000Z', [{ type: 'text', text: 'already read' }])]
      const view = await renderView()
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      mockLive = [...mockLive, reply('r1', '2026-11-23T01:01:00.000Z', [{ type: 'text', text: 'one' }])]
      await rerenderView(view)
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      mockLive = [...mockLive, reply('r2', '2026-11-23T01:02:00.000Z', [{ type: 'text', text: 'two' }])]
      await rerenderView(view)
      await finishTurn(view)

      expect(screen.getByTestId('chat-new-response-badge')).toHaveTextContent('2 new responses')
    })

    it('starts the count again after a tap on the pill, even with no scroll event after it', async () => {
      mockSessionStatus = 'running'
      mockLive = [reply('seen', '2026-11-23T01:00:00.000Z', [{ type: 'text', text: 'already read' }])]
      const view = await renderView()
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      mockLive = [...mockLive, reply('r1', '2026-11-23T01:01:00.000Z', [{ type: 'text', text: 'one' }])]
      await rerenderView(view)
      await fireEvent.press(screen.getByTestId('chat-jump-to-latest'))

      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      mockLive = [...mockLive, reply('r2', '2026-11-23T01:02:00.000Z', [{ type: 'text', text: 'two' }])]
      await rerenderView(view)
      await finishTurn(view)

      expect(screen.getByTestId('chat-new-response-badge')).toHaveTextContent('New response')
    })

    it('tints the pill border with the accent once a new response is waiting, and not before', async () => {
      mockSessionStatus = 'running'
      const view = await renderView()
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      const idleBorder = StyleSheet.flatten(screen.getByTestId('chat-jump-to-latest').props.style).borderColor

      await finishTurn(view)
      const pillBorder = StyleSheet.flatten(screen.getByTestId('chat-jump-to-latest').props.style).borderColor
      expect(pillBorder).toMatch(/8c$/)
      expect(idleBorder).not.toMatch(/8c$/)
    })

    it('starts the count again after the reader returns to the end', async () => {
      mockSessionStatus = 'running'
      mockLive = [reply('seen', '2026-11-23T01:00:00.000Z', [{ type: 'text', text: 'already read' }])]
      const view = await renderView()
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      mockLive = [...mockLive, reply('r1', '2026-11-23T01:01:00.000Z', [{ type: 'text', text: 'one' }])]
      await rerenderView(view)
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(AT_BOTTOM))

      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      mockLive = [
        ...mockLive,
        reply('r2', '2026-11-23T01:02:00.000Z', [{ type: 'text', text: 'two' }]),
        reply('r3', '2026-11-23T01:03:00.000Z', [{ type: 'text', text: 'three' }]),
      ]
      await rerenderView(view)
      await finishTurn(view)

      expect(screen.getByTestId('chat-new-response-badge')).toHaveTextContent('2 new responses')
    })

    it('stays off when the turn ends with the reader at the end', async () => {
      mockSessionStatus = 'running'
      const view = await renderView()
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(AT_BOTTOM))
      await finishTurn(view)
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      expect(screen.queryByTestId('chat-new-response-badge')).toBeNull()
    })

    it('clears when the reader taps the jump control', async () => {
      mockSessionStatus = 'running'
      const view = await renderView()
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      await finishTurn(view)
      await fireEvent.press(screen.getByTestId('chat-jump-to-latest'))
      await act(async () => screen.getByTestId('live-conversation-list').props.onScroll(SCROLLED_UP))
      expect(screen.queryByTestId('chat-new-response-badge')).toBeNull()
    })
  })

  // Copilot has no transcript, so its echo never arrives: the optimistic bubble must not
  // keep the thinking indicator up once the turn it started has ended.
  it('drops the thinking indicator when the turn ends even though no echo ever arrives', async () => {
    const view = await renderView()
    await fireEvent.changeText(screen.getByTestId('chat-message-input'), 'hello there')
    await fireEvent.press(screen.getByTestId('chat-send-button'))
    expect(screen.getByTestId('thinking-bubble')).toBeTruthy()

    mockSessionStatus = 'running'
    await view.rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />)
    mockSessionStatus = 'waiting_input'
    await view.rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />)

    await waitFor(() => expect(screen.queryByTestId('thinking-bubble')).toBeNull())
    expect(screen.getByText('hello there')).toBeTruthy()
  })

  // flash-list's autoscroll ignores the footer, so a short transcript left the
  // bubble's lower edge — the scanner — behind the composer.
  describe('working bubble layout', () => {
    async function sendAndLayoutBubble() {
      await renderView()
      await fireEvent.changeText(screen.getByTestId('chat-message-input'), 'hello there')
      await fireEvent.press(screen.getByTestId('chat-send-button'))
      scrollToEndMock.mockClear()
      await act(async () => screen.getByTestId('thinking-bubble').props.onLayout())
    }

    it('scrolls the bubble into view when the reader is at the end', async () => {
      await sendAndLayoutBubble()
      expect(scrollToEndMock).toHaveBeenCalled()
    })

    it('leaves a reader who scrolled up where they are', async () => {
      await renderView()
      await fireEvent.changeText(screen.getByTestId('chat-message-input'), 'hello there')
      await fireEvent.press(screen.getByTestId('chat-send-button'))
      const list = screen.getByTestId('live-conversation-list')
      await act(async () => list!.props.onScrollBeginDrag())
      await act(async () => list!.props.onScroll(SCROLLED_UP))
      scrollToEndMock.mockClear()

      await act(async () => screen.getByTestId('thinking-bubble').props.onLayout())
      expect(scrollToEndMock).not.toHaveBeenCalled()
    })

    // Measured on web: while the footer grows, a layout-driven scroll event at
    // offset 0 reports a gap of 173px, which cleared the tail flag for a reader
    // who never touched the list.
    it('still follows the bubble when a layout-driven scroll event reports a gap and the reader never dragged', async () => {
      await renderView()
      await fireEvent.changeText(screen.getByTestId('chat-message-input'), 'hello there')
      await fireEvent.press(screen.getByTestId('chat-send-button'))
      const layoutDriven = {
        nativeEvent: { contentOffset: { y: 0 }, contentSize: { height: 865 }, layoutMeasurement: { height: 692 } },
      }
      await act(async () => screen.getByTestId('live-conversation-list')!.props.onScroll(layoutDriven))
      scrollToEndMock.mockClear()

      await act(async () => screen.getByTestId('thinking-bubble').props.onLayout())
      expect(scrollToEndMock).toHaveBeenCalled()
    })
  })

  it('keeps composer text and does not leave an optimistic bubble when send fails', async () => {
    mockMutateAsync.mockRejectedValueOnce(new Error('offline'))
    await renderView()

    const input = screen.getByTestId('chat-message-input')
    await fireEvent.changeText(input, 'keep this')
    await fireEvent.press(screen.getByTestId('chat-send-button'))

    expect(mockMutateAsync).toHaveBeenCalledWith({ input: 'keep this', clientMessageId: expect.any(String) })
    expect(input.props.value).toBe('keep this')
    expect(screen.queryByTestId('message-text')).toBeNull()
  })

  it('does not duplicate the message once the WS echo arrives with the same text', async () => {
    const { rerender } = await renderView()

    const input = screen.getByTestId('chat-message-input')
    await fireEvent.changeText(input, 'ping')
    await fireEvent.press(screen.getByTestId('chat-send-button'))
    expect(screen.getByText('ping')).toBeTruthy()

    // The streamer echoes the user turn back over the WS.
    mockLive = [
      {
        id: 'echo-1',
        uuid: 'echo-1',
        role: 'user',
        content: [{ type: 'text', text: 'ping' }],
        timestamp: '2026-06-18T10:00:00Z',
        is_sidechain: false,
        parent_uuid: null,
      },
    ]
    rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />)

    expect(screen.getAllByText('ping')).toHaveLength(1)
  })

  // Regression: an attachment send's optimistic bubble shows the typed caption
  // alone, but the echoed JSONL line carries the full payload (`@path caption`)
  // — exact-string matching never saw these as the same message, so the
  // optimistic bubble was orphaned next to the real echo forever.
  it('does not duplicate the message when the echo carries an attachment @ref the optimistic bubble omitted', async () => {
    const { rerender } = await renderView()

    const input = screen.getByTestId('chat-message-input')
    await fireEvent.changeText(input, 'check this out')
    await fireEvent.press(screen.getByTestId('chat-send-button'))
    expect(screen.getByText('check this out')).toBeTruthy()

    mockLive = [
      {
        id: 'echo-2',
        uuid: 'echo-2',
        role: 'user',
        content: [{ type: 'text', text: '@uploads/photo.png check this out' }],
        timestamp: '2026-06-18T10:00:00Z',
        is_sidechain: false,
        parent_uuid: null,
      },
    ]
    await act(async () => {
      rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />)
    })

    expect(screen.getAllByTestId('message-text').map((n) => n.props.children)).toEqual([
      '@uploads/photo.png check this out',
    ])
  })

  // Regression: after an interrupt Claude puts the cancelled prompt back in its
  // input box, so the next send lands appended to it ("connected" + "I connected
  // to the server"). Text matching never cleared the optimistic bubble, which
  // then sat below every later reply. The streamer echoes the send's
  // clientMessageId on the saved line, and that id drops the bubble.
  const sendAndEcho = async (echoClientId: (sentId: string) => string | undefined) => {
    const { rerender } = await renderView()
    await fireEvent.changeText(screen.getByTestId('chat-message-input'), 'I connected to the server')
    await fireEvent.press(screen.getByTestId('chat-send-button'))

    const sent = mockMutateAsync.mock.calls.at(-1)?.[0] as unknown as { input: string; clientMessageId: string }
    expect(sent.input).toBe('I connected to the server')
    const clientMessageId = echoClientId(sent.clientMessageId)
    mockLive = [
      {
        id: 'echo-3',
        uuid: 'echo-3',
        role: 'user',
        content: [{ type: 'text', text: 'connectedI connected to the server' }],
        timestamp: '2026-06-18T10:00:00Z',
        is_sidechain: false,
        parent_uuid: null,
        ...(clientMessageId ? { clientMessageId } : {}),
      },
    ]
    await act(async () => {
      rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />)
    })
    return screen.getAllByTestId('message-text').map((n) => n.props.children)
  }

  it('drops the optimistic bubble by clientMessageId when the echo text differs', async () => {
    expect(await sendAndEcho((id) => id)).toEqual(['connectedI connected to the server'])
  })

  it('keeps the optimistic bubble when the differing echo carries no id', async () => {
    // Optimistic bubbles render before live messages.
    expect(await sendAndEcho(() => undefined)).toEqual([
      'I connected to the server',
      'connectedI connected to the server',
    ])
  })

  it('renders historical messages in message_index order, then live messages by arrival', async () => {
    // historical out of natural order to prove index sorting (not array order).
    mockHistorical = [
      { id: 'c1-1', uuid: 'h1', messageIndex: 1, role: 'assistant', content: [{ type: 'text', text: 'second' }], timestamp: '', is_sidechain: false, parent_uuid: null },
      { id: 'c1-0', uuid: 'h0', messageIndex: 0, role: 'user', content: [{ type: 'text', text: 'first' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    mockLive = [
      { id: 'L1', uuid: 'L1', role: 'assistant', content: [{ type: 'text', text: 'live-third' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    await renderView()

    const texts = screen.getAllByTestId('message-text').map((n) => n.props.children)
    expect(texts).toEqual(['first', 'second', 'live-third'])
  })
})

const ASSISTANT_LIVE: Message = {
  id: 'L-stream',
  uuid: 'L-stream',
  role: 'assistant',
  content: [{ type: 'text', text: 'streaming reply' }],
  timestamp: '',
  is_sidechain: false,
  parent_uuid: null,
}

function userEcho(text: string): Message {
  return {
    id: 'echo-q',
    uuid: 'echo-q',
    role: 'user',
    content: [{ type: 'text', text }],
    timestamp: '2026-06-18T10:00:00Z',
    is_sidechain: false,
    parent_uuid: null,
  }
}

function rerenderView(view: Awaited<ReturnType<typeof renderView>>) {
  return act(async () => {
    view.rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />)
  })
}

async function sendText(text: string) {
  await fireEvent.changeText(screen.getByTestId('chat-message-input'), text)
  await fireEvent.press(screen.getByTestId('chat-send-button'))
}

const renderedTexts = () => screen.getAllByTestId('message-text').map((n) => n.props.children)

describe('LiveConversationView — queued send during a turn', () => {
  beforeEach(() => {
    mockHistorical = []
    mockLive = [ASSISTANT_LIVE]
    mockPtyLines = []
    mockHistoryLoading = false
    mockSessionStatus = 'running'
  })

  it('mirrors live assistant text into the thinking bubble while the turn is running', async () => {
    await renderView()

    expect(renderedTexts()).toEqual(['streaming reply'])
    expect(screen.getAllByTestId('thinking-terminal-line').map((n) => n.props.children)).toContain('streaming reply')
  })

  it('does not repeat assistant text the terminal already echoes, and keeps the PTY tail last', async () => {
    mockPtyLines = ['> prompt', '● streaming reply']
    await renderView()

    const lines = screen.getAllByTestId('thinking-terminal-line').map((n) => n.props.children)
    expect(lines).toEqual(['> prompt', '● streaming reply'])
  })

  it('mirrors only the last few non-empty lines of a long reply, ahead of the PTY tail', async () => {
    const body = Array.from({ length: 12 }, (_, i) => `row ${i + 1}`)
    mockLive = [{ ...ASSISTANT_LIVE, content: [{ type: 'text', text: body.join('\n\n') }] }]
    mockPtyLines = ['pty tail']
    await renderView()

    const lines = screen.getAllByTestId('thinking-terminal-line').map((n) => n.props.children)
    expect(lines).toEqual(['row 8', 'row 9', 'row 10', 'row 11', 'row 12', 'pty tail'])
  })

  it('never turns mirrored assistant text into an answerable question card', async () => {
    mockLive = [
      {
        ...ASSISTANT_LIVE,
        content: [{ type: 'text', text: '? Delete every file?\n❯ 1. Yes\n  2. No' }],
      },
    ]
    mockPtyLines = []
    await renderView()

    expect(screen.queryByTestId('question-card')).toBeNull()
    expect(screen.getAllByTestId('thinking-terminal-line').map((n) => n.props.children)).toContain('? Delete every file?')
  })

  it('places a message sent mid-turn after the streaming reply, labelled queued', async () => {
    await renderView()
    await sendText('and also this')

    expect(renderedTexts()).toEqual(['streaming reply', 'and also this'])
    expect(screen.getAllByTestId('message-queued')).toHaveLength(1)
  })

  it('keeps the first message of a turn in its usual place when status flips to running after it', async () => {
    mockSessionStatus = 'waiting_input'
    mockLive = []
    const view = await renderView()
    await sendText('kick off')

    mockSessionStatus = 'running'
    mockLive = [ASSISTANT_LIVE]
    await rerenderView(view)

    expect(renderedTexts()).toEqual(['kick off', 'streaming reply'])
    expect(screen.queryByTestId('message-queued')).toBeNull()
  })

  it('sends on an idle session exactly as before: same slot, no label', async () => {
    mockSessionStatus = 'waiting_input'
    await renderView()
    await sendText('idle send')

    expect(renderedTexts()).toEqual(['idle send', 'streaming reply'])
    expect(screen.queryByTestId('message-queued')).toBeNull()
  })

  it('drops the queued label and uses the real message once its echo lands', async () => {
    const view = await renderView()
    await sendText('and also this')

    mockLive = [ASSISTANT_LIVE, userEcho('and also this')]
    await rerenderView(view)

    expect(renderedTexts()).toEqual(['streaming reply', 'and also this'])
    expect(screen.queryByTestId('message-queued')).toBeNull()
  })

  it('stops showing the label when the turn ends before the echo lands', async () => {
    const view = await renderView()
    await sendText('and also this')
    expect(screen.getAllByTestId('message-queued')).toHaveLength(1)

    mockSessionStatus = 'waiting_input'
    await rerenderView(view)

    expect(renderedTexts()).toEqual(['and also this', 'streaming reply'])
    expect(screen.queryByTestId('message-queued')).toBeNull()
  })

  it('keeps queued sends in send order below the reply', async () => {
    await renderView()
    await sendText('first queued')
    await sendText('second queued')

    expect(renderedTexts()).toEqual(['streaming reply', 'first queued', 'second queued'])
    expect(screen.getAllByTestId('message-queued')).toHaveLength(2)
  })
})

// A question card renders as the list's footer, which flash-list's autoscroll
// never measures (getChildContainerDimensions excludes header/footer), so
// nothing scrolls when one lands and its lower options can sit behind the
// composer. The list is re-pinned only for a reader who was still at the tail
// when the card arrived.
describe('LiveConversationView — question card arriving below the fold', () => {
  beforeEach(() => {
    mockHistorical = []
    mockLive = []
    mockPtyLines = []
    mockSessionStatus = 'waiting_input'
    mockSendInputState = { isError: false, error: null }
    for (const key of Object.keys(wsHandlers)) delete wsHandlers[key]
    scrollToEndMock.mockClear()
  })

  it('re-pins to the bottom when a card arrives while the reader is at the tail', async () => {
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    await act(async () => list!.props.onScrollBeginDrag())
    await act(async () => list!.props.onScroll(AT_BOTTOM))
    scrollToEndMock.mockClear()

    await act(async () => dispatchWs('question', QUESTION_MESSAGE))
    expect(screen.getByTestId('question-card')).toBeTruthy()
    // The card lays out over the frames after it mounts; the pin is what makes
    // the list follow it down to its true bottom.
    await act(async () => list!.props.onContentSizeChange(400, 5600))

    expect(scrollToEndMock).toHaveBeenCalled()
  })

  it('re-pins for a card scraped from terminal output too', async () => {
    mockSessionStatus = 'running'
    const view = await renderView()
    const list = screen.getByTestId('live-conversation-list')
    await act(async () => list!.props.onScrollBeginDrag())
    await act(async () => list!.props.onScroll(AT_BOTTOM))

    mockPtyLines = ['Do you trust the contents of this directory?', '> 1. Yes, continue', '2. No, quit']
    await act(async () => view.rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />))
    expect(screen.getByTestId('question-card')).toBeTruthy()
    scrollToEndMock.mockClear()
    await act(async () => list!.props.onContentSizeChange(400, 5600))

    expect(scrollToEndMock).toHaveBeenCalled()
  })

  it('leaves a reader who had scrolled away from the tail where they are', async () => {
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    await act(async () => list!.props.onScrollBeginDrag())
    await act(async () => list!.props.onScroll(SCROLLED_UP))
    scrollToEndMock.mockClear()

    await act(async () => dispatchWs('question', QUESTION_MESSAGE))
    expect(screen.getByTestId('question-card')).toBeTruthy()
    await act(async () => list!.props.onContentSizeChange(400, 5600))

    expect(scrollToEndMock).not.toHaveBeenCalled()
  })
})

// Regression: a resumed session's PTY replay lands before REST conversation
// history resolves, so "0 messages" briefly means "still loading", not
// "genuinely empty chat". Firing the raw-terminal fallback on that transient
// read is a one-way trip (app/session/[id].tsx's forceRawTerminal never
// resets), so it must wait for history to settle before deciding.
describe('LiveConversationView — raw-terminal fallback vs. history-loading race', () => {
  const LONG_PTY_BACKLOG = Array.from({ length: 30 }, (_, i) => `replayed line ${i}`)

  beforeEach(() => {
    mockHistorical = []
    mockLive = []
    mockPtyLines = []
    mockHistoryLoading = false
  })

  it('does not fall back to terminal while history is still loading, even with a large PTY backlog', async () => {
    mockHistoryLoading = true
    mockPtyLines = LONG_PTY_BACKLOG
    const onPreferRawTerminal = jest.fn()

    await renderView(onPreferRawTerminal)

    expect(onPreferRawTerminal).not.toHaveBeenCalled()
  })

  it('stays in chat once history loads with real messages, despite the same backlog', async () => {
    mockHistoryLoading = true
    mockPtyLines = LONG_PTY_BACKLOG
    const onPreferRawTerminal = jest.fn()
    const { rerender } = await renderView(onPreferRawTerminal)

    mockHistoryLoading = false
    mockHistorical = [
      { id: 'h1', uuid: 'h1', role: 'assistant', content: [{ type: 'text', text: 'resumed reply' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    await act(async () => rerender(
      <LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" onPreferRawTerminal={onPreferRawTerminal} />,
    ))

    expect(onPreferRawTerminal).not.toHaveBeenCalled()
  })

  it('still falls back to terminal once history has genuinely loaded empty with an active backlog', async () => {
    // Not a false positive on the fix: once loading has actually finished and
    // the chat is still empty while the PTY is clearly active, the original
    // chat_empty_pty_active signal must still fire.
    mockHistoryLoading = false
    mockHistorical = []
    mockPtyLines = LONG_PTY_BACKLOG
    const onPreferRawTerminal = jest.fn()

    await renderView(onPreferRawTerminal)

    expect(onPreferRawTerminal).toHaveBeenCalled()
  })
})

// POST /input answered 409 prompt_pending: a card is open on the host and the
// text was refused before any byte was written. Reached in the window before
// the card's own WS frame lands (once it has, send is disabled locally). The
// draft stays, no alert takes the focus, and the list jumps back to its tail —
// the card is the list footer in this view — with the server's message shown
// inline under the composer. (The composer itself drops the keyboard on send.)
describe('LiveConversationView — text refused while a prompt is open', () => {
  const PROMPT_PENDING_MESSAGE = 'A prompt is waiting for an answer; answer or dismiss it before sending text'
  let alertSpy: jest.SpyInstance

  beforeEach(() => {
    mockMutate.mockClear()
    mockMutateAsync.mockClear()
    mockSendInputState = { isError: false, error: null }
    mockHistorical = [
      { id: 'history-1', uuid: 'history-1', role: 'assistant', content: [{ type: 'text', text: 'Earlier message' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    mockLive = []
    mockPtyLines = []
    alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
  })
  afterEach(() => {
    alertSpy.mockRestore()
  })

  // Scroll away from the tail first: that is the state in which "jump back to
  // the card" is observable (the jump button is only rendered while the tail is
  // off-screen).
  async function dragThenSend(text: string) {
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    await act(async () => list!.props.onScroll(SCROLLED_UP))
    expect(screen.getByTestId('chat-jump-to-latest')).toBeTruthy()

    const input = screen.getByTestId('chat-message-input')
    await fireEvent.changeText(input, text)
    await act(async () => { fireEvent.press(screen.getByTestId('chat-send-button')) })
    return input
  }

  it('keeps the draft, jumps to the tail, and raises no alert', async () => {
    mockMutateAsync.mockRejectedValueOnce(new NetworkError(PROMPT_PENDING_MESSAGE, 'prompt_pending'))

    const input = await dragThenSend('keep me')

    expect(mockMutateAsync).toHaveBeenCalledWith({ input: 'keep me', clientMessageId: expect.any(String) })
    expect(input.props.value).toBe('keep me')
    // No optimistic bubble is left behind for the refused text.
    expect(screen.queryByText('keep me')).toBeNull()
    expect(alertSpy).not.toHaveBeenCalled()
    expect(screen.queryByTestId('chat-jump-to-latest')).toBeNull()
  })

  // Positive control: an ordinary failure still alerts and keeps the draft. The
  // send itself has already moved the reader to the end, before the refusal.
  it('still alerts and keeps the draft on an ordinary send failure', async () => {
    mockMutateAsync.mockRejectedValueOnce(new NetworkError('Failed to reach server'))

    const input = await dragThenSend('keep me')

    expect(input.props.value).toBe('keep me')
    expect(alertSpy).toHaveBeenCalledWith(expect.any(String), 'Failed to reach server')
    expect(screen.queryByTestId('chat-jump-to-latest')).toBeNull()
  })

  it('shows the server message inline under the composer once the send has settled', async () => {
    mockSendInputState = { isError: true, error: new NetworkError(PROMPT_PENDING_MESSAGE, 'prompt_pending') }
    await renderView()
    expect(screen.getByText(PROMPT_PENDING_MESSAGE)).toBeTruthy()
  })
})

// The 409 above can also land in the narrower window right after the user
// answers a card: the server took the answer but hasn't confirmed the gate is
// closed yet (the ghost, `answerPhase === 'pending'`). The server's message
// there describes a wrong-answer/still-open refusal that isn't true — the
// user just answered — so a local line replaces it. Every other phase,
// including the gate still being open (`'active'`), keeps the server's
// wording, because that text is accurate there.
describe('LiveConversationView — send refused while the ghost is pending', () => {
  const PROMPT_PENDING_MESSAGE = 'A prompt is waiting for an answer; answer or dismiss it before sending text'
  const GHOST_LOCAL_MESSAGE = 'Waiting for the prompt to close; try again in a moment.'

  beforeEach(() => {
    mockMutate.mockClear()
    mockMutateAsync.mockClear()
    mockSendInputState = { isError: false, error: null }
    mockHistorical = []
    mockLive = []
    mockPtyLines = []
    for (const key of Object.keys(wsHandlers)) delete wsHandlers[key]
  })

  it('keeps the server message while the gate is still active', async () => {
    const { rerender } = await renderView()
    await act(async () => dispatchWs('question', QUESTION_MESSAGE))
    expect(screen.getByTestId('question-card')).toBeTruthy()

    mockSendInputState = { isError: true, error: new NetworkError(PROMPT_PENDING_MESSAGE, 'prompt_pending') }
    await act(async () => rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />))

    expect(screen.getByText(PROMPT_PENDING_MESSAGE)).toBeTruthy()
    expect(screen.queryByText(GHOST_LOCAL_MESSAGE)).toBeNull()
  })

  // Decision D6: an incoming question never moves a reader. When one lands
  // off-screen the jump control announces it instead.
  it('flags a waiting question when the reader has scrolled away', async () => {
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    await act(async () => list!.props.onScroll(SCROLLED_UP))
    expect(screen.getByTestId('chat-jump-to-latest')).toBeTruthy()

    await act(async () => dispatchWs('question', QUESTION_MESSAGE))

    expect(screen.getByTestId('chat-question-waiting')).toBeTruthy()
    expect(screen.queryByTestId('chat-jump-to-latest')).toBeNull()
    expect(screen.getByLabelText('Question waiting below')).toBeTruthy()
  })

  it('shows no jump control for a question while the reader is at the end', async () => {
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    await act(async () => list!.props.onScroll(AT_BOTTOM))
    await act(async () => dispatchWs('question', QUESTION_MESSAGE))

    expect(screen.queryByTestId('chat-question-waiting')).toBeNull()
    expect(screen.queryByTestId('chat-jump-to-latest')).toBeNull()
  })

  it('shows the local ghost message once the answer has been sent and is pending confirmation', async () => {
    const { rerender } = await renderView()
    await act(async () => dispatchWs('question', QUESTION_MESSAGE))
    expect(screen.getByTestId('question-card')).toBeTruthy()

    await act(async () => fireEvent.press(screen.getByLabelText('Option A')))
    expect(screen.getByTestId('question-card-ghost')).toBeTruthy()

    mockSendInputState = { isError: true, error: new NetworkError(PROMPT_PENDING_MESSAGE, 'prompt_pending') }
    await act(async () => rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />))

    expect(screen.getByText(GHOST_LOCAL_MESSAGE)).toBeTruthy()
    expect(screen.queryByText(PROMPT_PENDING_MESSAGE)).toBeNull()
  })
})

// A status flip away from waiting_input drops the server card, and the PTY
// scrape takes over. The menu is still open in the terminal, so the composer
// has to stay locked for as long as the scraped card is up.
describe('LiveConversationView — send while a scraped card is on screen', () => {
  const SCRAPED_MENU = ['Do you trust the contents of this directory?', '> 1. Yes, continue', '2. No, quit']
  const statusUpdate = (status: string) => ({ type: 'session_update', session: { id: 'sess1', status } })

  beforeEach(() => {
    mockMutate.mockClear()
    mockSendInputState = { isError: false, error: null }
    mockSessionStatus = 'waiting_input'
    mockHistorical = []
    mockLive = []
    mockPtyLines = []
    for (const key of Object.keys(wsHandlers)) delete wsHandlers[key]
  })

  async function typeAndSend(text: string) {
    await fireEvent.changeText(screen.getByTestId('chat-message-input'), text)
    await act(async () => { fireEvent.press(screen.getByTestId('chat-send-button')) })
  }

  it('keeps send disabled after a status flip hands the card to the terminal scrape', async () => {
    const { rerender } = await renderView()
    await act(async () => dispatchWs('session_update', statusUpdate('waiting_input')))
    await act(async () => dispatchWs('question', QUESTION_MESSAGE))
    expect(screen.getByTestId('question-card')).toBeTruthy()

    mockPtyLines = SCRAPED_MENU
    mockSessionStatus = 'running'
    await act(async () => dispatchWs('session_update', statusUpdate('running')))
    await act(async () => rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />))
    expect(screen.queryByText('Which approach?')).toBeNull()
    expect(screen.getAllByLabelText('No, quit').length).toBeGreaterThan(0)

    await typeAndSend('hello there')
    expect(mockMutate).not.toHaveBeenCalled()
  })

  it('sends again once the scraped card is gone', async () => {
    mockPtyLines = SCRAPED_MENU
    mockSessionStatus = 'running'
    const { rerender } = await renderView()
    expect(screen.getAllByLabelText('No, quit').length).toBeGreaterThan(0)

    mockPtyLines = []
    await act(async () => rerender(<LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />))
    await typeAndSend('hello there')
    expect(mockMutate).toHaveBeenCalledWith({ input: 'hello there', clientMessageId: expect.any(String) }, expect.anything())
  })
})

// The bubble view hosts the same card, so its Cancel has to take the same
// bound route; the full reply handling is covered in PromptAnswerSeam.
describe('LiveConversationView — cancel on a prompt card', () => {
  it('sends the Escape bound to the card promptId over raw-key', async () => {
    useServersStore.setState({
      servers: {
        srv1: {
          id: 'srv1',
          url: 'http://srv1',
          apiKey: 'key',
          isConnected: true,
          connectionError: null,
          serverInfo: { version: '1', machineName: 'mac', platform: 'macOS', activeSessions: 0, rawKeys: true },
        },
      },
    })
    const prompt: Prompt = {
      schemaVersion: 1,
      sessionId: 'sess1',
      promptId: 'prompt-1',
      revision: 1,
      state: 'open',
      intent: 'approval',
      title: 'Approval',
      message: 'Do you want to proceed?',
      questions: [{
        questionId: 'q-1',
        text: 'Do you want to proceed?',
        inputMode: 'single',
        options: [{ optionId: 'opt-yes', label: 'Yes' }, { optionId: 'opt-no', label: 'No' }],
        allowOther: false,
        secret: 'unknown',
      }],
      answerRequirement: 'unknown',
      expiresAt: null,
      provenance: { source: 'screen', confidence: 'inferred' },
    }
    await renderView()
    await act(async () => dispatchWs('prompt_snapshot', { type: 'prompt_snapshot', schemaVersion: 1, sessionId: 'sess1', sequence: 1, prompts: [prompt] }))

    await act(async () => { fireEvent.press(screen.getAllByLabelText('Cancel')[0]) })

    expect(mockRawKeyMutate).toHaveBeenCalledWith({ action: 'escape', promptId: 'prompt-1' }, expect.any(Object))
    expect(screen.getByTestId('question-card')).toBeTruthy()
  })
})

describe('LiveConversationView virtualized paging', () => {
  it('asks for older history once while a slow page is still loading, and never cancels it', async () => {
    mockHasNextPage = true
    mockHistorical = [
      { id: 'h1', uuid: 'h1', role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    mockLive = []
    await renderView()
    const list = screen.getByTestId('live-conversation-list')
    expect(list.props.onStartReached).toEqual(expect.any(Function))

    // FlashList re-fires onStartReached each time the reader re-enters the top
    // zone; a reader bouncing at the top during a slow fetch must not restart it.
    await act(async () => {
      list.props.onStartReached()
      list.props.onStartReached()
      list.props.onStartReached()
    })
    expect(mockFetchNextPage).toHaveBeenCalledTimes(1)
    expect(mockFetchNextPage).toHaveBeenCalledWith({ cancelRefetch: false })
    mockHistorical = []
  })

  it('exposes no backward-page handler once the whole history is loaded', async () => {
    mockHasNextPage = false
    await renderView()
    expect(screen.getByTestId('live-conversation-list').props.onStartReached).toBeUndefined()
  })

  it('keeps renderItem stable across a PTY-driven re-render so mounted rows are not re-rendered', async () => {
    mockHistorical = [
      { id: 'h1', uuid: 'h1', role: 'user', content: [{ type: 'text', text: 'hello' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    mockPtyLines = []
    const view = await renderView()
    // Read the prop at the FlashList boundary (recorded by the jest.setup mock),
    // not off the host view: RN's FlatList hands its ScrollView a fresh
    // renderItem wrapper on every render.
    const listRenderItem = () => listPropsByTestId['live-conversation-list']?.renderItem
    const before = listRenderItem()
    expect(before).toEqual(expect.any(Function))

    // A new PTY chunk re-renders the view (useTerminalStream state) without
    // changing the messages. FlashList's ViewHolder memo compares renderItem by
    // identity, so a fresh closure here would re-render every mounted row.
    mockPtyLines = ['$ npm test']
    await act(async () => {
      view.rerender(
        <LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />,
      )
    })
    expect(listRenderItem()).toBe(before)
    mockHistorical = []
    mockPtyLines = []
  })
})

// Kept above the session_update cache test: after it, a question arriving on a
// fresh mount never opens the card in this file.
describe('LiveConversationView — "Chat about this"', () => {
  beforeEach(() => {
    mockHistorical = []
    mockLive = []
    mockPtyLines = []
    mockSendInputState = { isError: false, error: null }
    for (const key of Object.keys(wsHandlers)) delete wsHandlers[key]
  })

  function setQuestionOther(supported: boolean) {
    useServersStore.setState({
      servers: {
        srv1: {
          id: 'srv1',
          url: 'http://srv1',
          apiKey: 'key',
          isConnected: true,
          connectionError: null,
          serverInfo: { version: '1', machineName: 'mac', platform: 'macOS', activeSessions: 0, ...(supported ? { questionOther: true } : {}) },
        },
      },
    })
  }

  it('hides the terminal rows on a server without questionOther', async () => {
    setQuestionOther(false)
    await renderView()
    await act(async () => dispatchWs('question', { ...QUESTION_MESSAGE, toolUseId: 'q-chat' }))
    expect(screen.getByTestId('question-card')).toBeTruthy()
    expect(screen.queryAllByLabelText('Chat about this')).toHaveLength(0)
  })

  it('puts the question in the composer placeholder once the answer lands', async () => {
    setQuestionOther(true)
    await renderView()
    await act(async () => dispatchWs('question', { ...QUESTION_MESSAGE, toolUseId: 'q-chat' }))

    await act(async () => { fireEvent.press(screen.getAllByLabelText('Chat about this')[0]) })

    await waitFor(() => expect(screen.getByTestId('chat-message-input').props.placeholder).toBe('Which approach?'))
  })
})

describe('LiveConversationView — a send the agent never submitted', () => {
  beforeEach(() => {
    mockHistorical = []
    mockLive = []
    mockPtyLines = []
    mockHistoryLoading = false
    mockSessionStatus = 'waiting_input'
    mockMutateAsync.mockClear()
    mockSendKeysAsync.mockClear()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  async function sendWithCount(text: string, promptCount: number) {
    mockMutateAsync.mockResolvedValueOnce({ ok: true, promptCount })
    await sendText(text)
  }

  const resend = async () => {
    await fireEvent.press(screen.getByTestId('pending-send-not-delivered'))
    await fireEvent.press(screen.getByTestId('pending-send-resend'))
  }

  it('marks a send the session reports as not submitted, and Resend sends Enter only', async () => {
    const view = await renderView()
    await sendWithCount('ship it', 7)
    expect(screen.queryByTestId('pending-send-not-delivered')).toBeNull()

    mockInputNotSubmitted = { promptCount: 7, at: '2026-11-21T09:00:00Z' }
    await rerenderView(view)

    await resend()
    expect(mockSendKeysAsync).toHaveBeenCalledWith('\r')
    expect(mockMutateAsync).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('pending-send-not-delivered')).toBeNull()
    expect(renderedTexts()).toEqual(['ship it'])
  })

  it('ignores a report for a different prompt count', async () => {
    const view = await renderView()
    await sendWithCount('ship it', 7)
    mockInputNotSubmitted = { promptCount: 6, at: '2026-11-21T09:00:00Z' }
    await rerenderView(view)
    expect(screen.queryByTestId('pending-send-not-delivered')).toBeNull()
  })

  it('flags only the latest bubble when two share a prompt count', async () => {
    const view = await renderView()
    await sendWithCount('one', 3)
    await sendWithCount('two', 3)
    mockInputNotSubmitted = { promptCount: 3, at: '2026-11-21T09:00:00Z' }
    await rerenderView(view)
    expect(screen.getAllByTestId('pending-send-not-delivered')).toHaveLength(1)
    // The older one would have a newer bubble after it, which blocks Resend.
    expect(screen.getByTestId('pending-send-not-delivered').props.accessibilityState?.disabled).toBe(false)
  })

  it('treats the echo as sent, even after the bubble was flagged', async () => {
    const view = await renderView()
    await sendWithCount('ship it', 7)
    mockInputNotSubmitted = { promptCount: 7, at: '2026-11-21T09:00:00Z' }
    await rerenderView(view)

    mockLive = [userEcho('ship it')]
    await rerenderView(view)
    expect(renderedTexts()).toEqual(['ship it'])
    expect(screen.queryByTestId('pending-send-not-delivered')).toBeNull()
    expect(usePendingSendsStore.getState().byKey).toEqual({})
  })

  const wait = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms)
    })

  it('marks a send with no echo after 10 s, and clears the mark when the echo lands late', async () => {
    const view = await renderView()
    // Faked only after the first commit: rendering under fake timers stalls once an
    // earlier test in this file has left a sync act() behind.
    jest.useFakeTimers()
    await sendWithCount('ship it', 7)
    await wait(9_900)
    expect(screen.queryByTestId('pending-send-not-delivered')).toBeNull()
    await wait(200)
    expect(screen.getByTestId('pending-send-not-delivered')).toBeTruthy()

    mockLive = [userEcho('ship it')]
    await rerenderView(view)
    expect(screen.queryByTestId('pending-send-not-delivered')).toBeNull()
    expect(renderedTexts()).toEqual(['ship it'])
  })

  it('stays Queued while the agent works, and gets the mark only 10 s after the turn ends', async () => {
    const view = await renderView()
    jest.useFakeTimers()
    mockSessionStatus = 'running'
    await rerenderView(view)
    await sendWithCount('ship it', 7)
    await wait(30_000)
    expect(screen.queryByTestId('pending-send-not-delivered')).toBeNull()
    expect(screen.getByTestId('message-queued')).toBeTruthy()

    mockSessionStatus = 'waiting_input'
    await rerenderView(view)
    await wait(9_900)
    expect(screen.queryByTestId('pending-send-not-delivered')).toBeNull()
    await wait(200)
    expect(screen.getByTestId('pending-send-not-delivered')).toBeTruthy()

    // A later turn does not move a lost send back into the queue.
    mockSessionStatus = 'running'
    await rerenderView(view)
    expect(screen.getByTestId('pending-send-not-delivered')).toBeTruthy()
    expect(screen.queryByTestId('message-queued')).toBeNull()
  })

  it('Resend types a lost message again, attachments included, and keeps one bubble', async () => {
    await renderView()
    jest.useFakeTimers()
    usePendingSendsStore.getState().add('srv1::sess1', {
      id: 'optimistic-old', text: 'ship it', payload: 'ship it @/tmp/a.png', sentAt: Date.now(),
    })
    await wait(10_100)

    await resend()
    expect(mockSendKeysAsync).not.toHaveBeenCalled()
    expect(mockMutateAsync).toHaveBeenCalledTimes(1)
    expect(mockMutateAsync.mock.calls[0][0]).toMatchObject({ input: 'ship it @/tmp/a.png' })
    expect(renderedTexts()).toEqual(['ship it'])
    expect(screen.queryByTestId('pending-send-not-delivered')).toBeNull()
  })

  it('stores what was posted when it differs from what the bubble shows', async () => {
    await renderView()
    await act(async () => {
      useAttachmentDraftsStore.getState().update('srv1::sess1', () => [
        { id: 'a1', path: '/tmp/a.png', originalName: 'a.png', sizeBytes: 1, mimeType: 'image/png', localUri: 'file:///a.png' },
      ])
    })
    await sendText('ship it')

    expect(usePendingSendsStore.getState().byKey['srv1::sess1']?.[0]).toMatchObject({
      text: 'ship it',
      payload: '@/tmp/a.png ship it',
    })
    useAttachmentDraftsStore.setState({ byKey: {} })
  })

  it('keeps the bubble and its mark when Resend fails', async () => {
    await renderView()
    jest.useFakeTimers()
    await sendWithCount('ship it', 7)
    await wait(10_100)

    mockMutateAsync.mockRejectedValueOnce(new Error('offline'))
    await resend()
    expect(renderedTexts()).toEqual(['ship it'])
    expect(screen.getByTestId('pending-send-not-delivered')).toBeTruthy()
  })

  it('keeps an unconfirmed bubble through a history refetch that lacks its echo', async () => {
    const view = await renderView()
    await sendWithCount('ship it', 7)
    mockHistorical = [
      { id: 'c1-0', uuid: 'h0', messageIndex: 0, role: 'assistant', content: [{ type: 'text', text: 'earlier' }], timestamp: '', is_sidechain: false, parent_uuid: null },
    ]
    await rerenderView(view)
    expect(renderedTexts()).toEqual(['earlier', 'ship it'])
  })

  it('keeps the bubble across an app reload', async () => {
    const view = await renderView()
    await sendWithCount('ship it', 7)
    view.unmount()

    // A cold start: memory is empty and only storage survives. setState writes
    // through the persist middleware, so put the stored copy back afterwards.
    const stored = await AsyncStorage.getItem('threadbase_pending_sends')
    expect(stored).toContain('ship it')
    usePendingSendsStore.setState({ byKey: {} })
    await AsyncStorage.setItem('threadbase_pending_sends', stored ?? '')
    await act(async () => {
      await usePendingSendsStore.persist.rehydrate()
    })

    mockInputNotSubmitted = { promptCount: 7, at: '2026-11-21T09:00:00Z' }
    await renderView()
    expect(renderedTexts()).toEqual(['ship it'])
    expect(screen.getByTestId('pending-send-not-delivered')).toBeTruthy()
  })

  it('disables the mark while a newer message is still pending', async () => {
    const view = await renderView()
    await sendWithCount('one', 3)
    await sendWithCount('two', 4)
    mockInputNotSubmitted = { promptCount: 3, at: '2026-11-21T09:00:00Z' }
    await rerenderView(view)

    const mark = screen.getByTestId('pending-send-not-delivered')
    expect(mark.props.accessibilityState?.disabled).toBe(true)
    await fireEvent.press(mark)
    expect(screen.queryByTestId('pending-send-resend')).toBeNull()
  })
})

describe('LiveConversationView — session_update cache write', () => {
  const key = ['session', 'srv1', 'sess1']
  const cached: Session = {
    id: 'sess1',
    status: 'running',
    ptyAttached: true,
    projectPath: '/p',
    projectName: 'p',
    lastOutput: '',
    elapsedMs: 0,
    promptCount: 1,
    startedAt: '2026-01-01T00:00:00Z',
    subStatus: null,
    effort: 'high',
    permissionMode: 'accept edits on',
    model: 'Opus 4.8',
  }

  it('keeps REST-only fields the WS frame omits while the view is mounted', async () => {
    // effort/permissionMode/model come only from GET /sessions/:id; a broadcast
    // session_update never carries them, so a whole-object replace erases them.
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    queryClient.setQueryData(key, cached)
    const view = await render(
      <LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />,
      {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      },
    )

    const { effort, permissionMode, model, ...frame } = cached
    await act(async () => {
      dispatchWs('session_update', { type: 'session_update', session: { ...frame, status: 'idle' } })
    })

    expect(queryClient.getQueryData<Session>(key)).toMatchObject({
      status: 'idle',
      effort,
      permissionMode,
      model,
    })
    await view.unmount()
  })
})

describe('LiveConversationView — drain follows focus', () => {
  it('disables conversation drain while the chat is blurred', async () => {
    const focused = useIsFocused as jest.Mock
    try {
      focused.mockReturnValue(true)
      const view = await render(
        <LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />,
        { wrapper: createWrapper() },
      )
      expect(mockUseConversationOpts.current?.drainEnabled).toBe(true)

      focused.mockReturnValue(false)
      await view.rerender(
        <LiveConversationView serverId="srv1" sessionId="sess1" conversationId="conv1" />,
      )
      expect(mockUseConversationOpts.current?.drainEnabled).toBe(false)
    } finally {
      focused.mockReturnValue(true)
    }
  })
})
