import React, { type ReactNode } from 'react'
import { renderHook, act } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useConversationStream } from '@/hooks/useConversationStream'

type ClientHandler = (msg: { type: string; sessionId: string; line: string }) => void

jest.mock('@/services/ws-client', () => {
  const clientListeners = new Map<string, Set<ClientHandler>>()
  return {
    wsManager: {
      getClient: () => ({
        on: (type: string, handler: ClientHandler) => {
          if (!clientListeners.has(type)) clientListeners.set(type, new Set())
          clientListeners.get(type)!.add(handler)
          return () => clientListeners.get(type)!.delete(handler)
        },
      }),
      onAnyStatusChange: () => () => {},
    },
    __wsTest: {
      emit: (type: string, msg: { type: string; sessionId: string; line: string }) => {
        clientListeners.get(type)?.forEach((l) => l(msg))
      },
    },
  }
})

const { __wsTest } = jest.requireMock('@/services/ws-client') as {
  __wsTest: { emit: (type: string, msg: { type: string; sessionId: string; line: string }) => void }
}

async function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  )
  return renderHook(() => useConversationStream('srv-1', 'sess-1', 'conv-1'), { wrapper })
}

describe('useConversationStream – user line parsing', () => {
  // Real Claude Code writes a typed user prompt with `content` as a bare string,
  // not an array of blocks. The live parser must render it as a user text bubble.
  it('renders a user conversation_event whose content is a plain string', async () => {
    const { result } = await setup()

    const line = JSON.stringify({
      type: 'user',
      uuid: 'u-1',
      timestamp: '2026-07-12T00:00:00.000Z',
      message: { role: 'user', content: 'hello there' },
    })
    await act(() => __wsTest.emit('conversation_event', { type: 'conversation_event', sessionId: 'sess-1', line }))

    expect(result.current.liveMessages).toHaveLength(1)
    expect(result.current.liveMessages[0]).toMatchObject({
      role: 'user',
      content: [{ type: 'text', text: 'hello there' }],
    })
  })

  // Claude Code 2.1.278 records a pasted prompt and a slash command in markup; the
  // bubble has to read as sent or the optimistic echo never clears.
  it('shows pasted prompts and slash commands as the user sent them', async () => {
    const { result } = await setup()

    const lines = [
      { type: 'user', uuid: 'u-2', message: { role: 'user', content: '\n\n<pasted_content id="1643">\nList all files\n</pasted_content id="1643">\n' } },
      { type: 'user', uuid: 'u-3', message: { role: 'user', content: '<command-message>doctor</command-message>\n<command-name>/doctor</command-name>' } },
      { type: 'user', uuid: 'u-4', message: { role: 'user', content: [{ type: 'text', text: '<pasted_content id="0b2e">\nhi\n</pasted_content id="0b2e">' }] } },
      { type: 'assistant', uuid: 'a-1', message: { role: 'assistant', content: [{ type: 'text', text: '<command-name>/doctor</command-name>' }] } },
    ]
    for (const entry of lines) {
      const line = JSON.stringify({ ...entry, timestamp: '2026-09-21T17:30:00.000Z' })
      await act(() => __wsTest.emit('conversation_event', { type: 'conversation_event', sessionId: 'sess-1', line }))
    }

    expect(result.current.liveMessages.map((m) => m.content)).toEqual([
      [{ type: 'text', text: 'List all files' }],
      [{ type: 'text', text: '/doctor' }],
      [{ type: 'text', text: 'hi' }],
      [{ type: 'text', text: '<command-name>/doctor</command-name>' }],
    ])
  })

  // Claude Code injects a finished background Task tool's report back into the
  // transcript as role:user text wrapped in <task-notification> — never typed
  // by the human. Rendering it as a normal user bubble reads as if the user
  // had sent it; drop it instead, same as an injected Codex context message.
  it('drops a role:user <task-notification> line instead of rendering it as a sent message', async () => {
    const { result } = await setup()

    const real = JSON.stringify({
      type: 'user',
      uuid: 'u-real',
      message: { role: 'user', content: 'what do you think?' },
    })
    const notification = JSON.stringify({
      type: 'user',
      uuid: 'u-notif',
      message: {
        role: 'user',
        content: '<task-notification>\n<task-id>abc123</task-id>\n<status>completed</status>\n</task-notification>\n',
      },
    })
    for (const line of [real, notification]) {
      await act(() => __wsTest.emit('conversation_event', { type: 'conversation_event', sessionId: 'sess-1', line }))
    }

    expect(result.current.liveMessages).toHaveLength(1)
    expect(result.current.liveMessages[0].content).toEqual([{ type: 'text', text: 'what do you think?' }])
  })
})

// Lines as streamer 1.98.0's toClaudeShapedLine emits them for a Codex
// exec_command call and its output (separate messages, paired by call_id).
describe('useConversationStream – Codex tool call pairing', () => {
  it('keeps the tool_use id and the tool_result tool_use_id', async () => {
    const { result } = await setup()

    const call = JSON.stringify({
      type: 'assistant',
      uuid: 'fc_0a1b2c3d4e5f60718293a4b5',
      timestamp: '2026-09-19T08:12:03.411Z',
      message: {
        role: 'assistant',
        content: [
          {
            type: 'tool_use',
            id: 'call_Xk2mP9qR4tV7wY1zB3dF6hJ8',
            name: 'exec_command',
            input: { cmd: 'npm run typecheck', workdir: '/Users/dev/tb-mobile' },
          },
        ],
      },
    })
    const output = JSON.stringify({
      type: 'user',
      uuid: 'fco_0a1b2c3d4e5f60718293a4b6',
      timestamp: '2026-09-19T08:12:09.027Z',
      message: {
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: 'call_Xk2mP9qR4tV7wY1zB3dF6hJ8',
            content: '> threadbase-mobile@1.0.0 typecheck\n> tsc --noEmit\n',
            is_error: false,
          },
        ],
      },
    })
    await act(() => __wsTest.emit('conversation_event', { type: 'conversation_event', sessionId: 'sess-1', line: call }))
    await act(() => __wsTest.emit('conversation_event', { type: 'conversation_event', sessionId: 'sess-1', line: output }))

    expect(result.current.liveMessages.map((m) => m.content[0])).toEqual([
      expect.objectContaining({ type: 'tool_use', id: 'call_Xk2mP9qR4tV7wY1zB3dF6hJ8', name: 'exec_command' }),
      expect.objectContaining({ type: 'tool_result', toolUseId: 'call_Xk2mP9qR4tV7wY1zB3dF6hJ8' }),
    ])
  })
})

// Claude Code writes its compaction summary as a type:user line flagged
// isCompactSummary. A live line must keep the flag, or the card the REST path
// renders shows up as a user bubble until the next reload.
describe('useConversationStream – compaction summary', () => {
  it('keeps isCompactSummary on a live line, for string and block content', async () => {
    const { result } = await setup()
    const lines = [
      { type: 'user', uuid: 'cs-1', isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: 'This session is being continued…' } },
      { type: 'user', uuid: 'cs-2', isCompactSummary: true, message: { role: 'user', content: [{ type: 'text', text: 'Summary:' }] } },
      { type: 'user', uuid: 'u-plain', message: { role: 'user', content: 'hi' } },
    ]
    for (const entry of lines) {
      await act(() => __wsTest.emit('conversation_event', { type: 'conversation_event', sessionId: 'sess-1', line: JSON.stringify(entry) }))
    }

    expect(result.current.liveMessages.map((m) => m.is_compact_summary)).toEqual([true, true, undefined])
  })

  // A prompt sent while Claude is mid-turn is written only as a queued_command
  // attachment, never as a `user` line (the scanner converts it for history).
  const queuedLine = (commandMode: string, kind: string) =>
    JSON.stringify({
      type: 'attachment',
      uuid: 'q-1',
      timestamp: '2026-12-14T00:00:00.000Z',
      attachment: { type: 'queued_command', commandMode, origin: { kind }, prompt: 'and also this' },
    })
  const emitLine = (line: string) =>
    act(() => __wsTest.emit('conversation_event', { type: 'conversation_event', sessionId: 'sess-1', line }))

  it('renders a queued prompt attachment as a user message', async () => {
    const { result } = await setup()
    await emitLine(queuedLine('prompt', 'human'))

    expect(result.current.liveMessages).toHaveLength(1)
    expect(result.current.liveMessages[0]).toMatchObject({
      uuid: 'q-1',
      role: 'user',
      content: [{ type: 'text', text: 'and also this' }],
    })
  })

  it.each([
    ['task-notification', 'human'],
    ['prompt', 'peer'],
  ])('ignores a queued_command with commandMode %s from %s', async (commandMode, kind) => {
    const { result } = await setup()
    await emitLine(queuedLine(commandMode, kind))

    expect(result.current.liveMessages).toHaveLength(0)
  })
})
