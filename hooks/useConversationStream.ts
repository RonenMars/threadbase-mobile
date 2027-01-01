// hooks/useConversationStream.ts
import { useEffect, useRef, useState, useCallback } from 'react'
import { useFocusEffect, useIsFocused } from 'expo-router'
import { wsManager } from '@/services/ws-client'
import type { Message, MessageContent } from '@/types/api'
import { cliPromptText } from '@/lib/cliPromptText'
import { isCodexInjectedContext } from '@/lib/codexInjectedContext'
import { isTaskNotification } from '@/lib/taskNotificationContext'

function extractCodexText(content: unknown): string {
  if (typeof content === 'string') return content.trim()
  if (!Array.isArray(content)) return ''
  return content
    .map((item) => {
      if (typeof item === 'string') return item
      const block = item as { type?: string; text?: string }
      const t = block?.type
      if ((t === 'input_text' || t === 'output_text' || t === 'text') && typeof block.text === 'string') {
        return block.text
      }
      return ''
    })
    .filter(Boolean)
    .join('')
    .trim()
}

/** Defense-in-depth: older streamers still emit raw Codex JSONL over WS. */
function parseCodexLineToMessage(entry: Record<string, unknown>, seq?: number | null): Message | null {
  if (entry.type !== 'response_item') return null
  const payload = entry.payload as
    | { type?: string; role?: string; content?: unknown; id?: string }
    | undefined
  if (!payload || payload.type !== 'message') return null
  const role = payload.role
  if (role !== 'user' && role !== 'assistant') return null
  const text = extractCodexText(payload.content)
  if (!text) return null
  if (role === 'user' && isCodexInjectedContext(text)) return null

  const timestamp = typeof entry.timestamp === 'string' ? entry.timestamp : new Date().toISOString()
  const uuid =
    typeof payload.id === 'string' && payload.id.length > 0
      ? payload.id
      : `codex-${role}-${timestamp}-${text.slice(0, 24)}`

  return {
    id: uuid,
    uuid,
    role,
    content: [{ type: 'text', text }],
    timestamp,
    is_sidechain: false,
    parent_uuid: null,
    messageIndex: typeof seq === 'number' ? seq : undefined,
  }
}

function parseLineToMessage(line: string, seq?: number | null): Message | null {
  try {
    const entry = JSON.parse(line) as {
      type: string
      message?: { role: 'user' | 'assistant'; content?: unknown[] | string }
      uuid?: string
      timestamp?: string
      isMeta?: boolean
      isSidechain?: boolean
      isCompactSummary?: boolean
      parentUuid?: string | null
      payload?: unknown
      clientMessageId?: string
      attachment?: {
        type?: string
        commandMode?: string
        origin?: { kind?: string }
        prompt?: string | object[]
      }
    }

    // A prompt sent mid-turn is written only as a queued_command attachment. The
    // scanner turns it into a user turn for history; do the same for the live line.
    const queued = entry.attachment
    if (
      entry.type === 'attachment' &&
      queued?.type === 'queued_command' &&
      queued.commandMode === 'prompt' &&
      queued.origin?.kind === 'human'
    ) {
      entry.type = 'user'
      entry.message = { role: 'user', content: queued.prompt }
    }

    // Codex rollout shape (raw) — normalize before the Claude path rejects it.
    if (entry.type === 'response_item' || entry.type === 'event_msg' || entry.type === 'session_meta') {
      return parseCodexLineToMessage(entry as Record<string, unknown>, seq)
    }

    if (entry.isMeta) return null
    if (entry.type !== 'user' && entry.type !== 'assistant') return null
    if (!entry.message?.role) return null
    const isUser = entry.message.role === 'user'
    // Token stats live on the preceding compact_boundary line; the card renders
    // without them until the REST load fills them in.
    const compact = entry.isCompactSummary ? { is_compact_summary: true, compaction: null } : {}
    const clientId = typeof entry.clientMessageId === 'string' ? { clientMessageId: entry.clientMessageId } : {}

    // Claude Code writes a typed user prompt with `content` as a bare string,
    // not an array of blocks. Normalize it to a single text block (mirrors the
    // streamer's normalizeContent + scanner's extractTextContent) so the user's
    // own message renders instead of throwing on `.flatMap` and being dropped.
    const rawContentValue = entry.message.content ?? []
    if (typeof rawContentValue === 'string') {
      if (isUser && isTaskNotification(rawContentValue)) return null
      return {
        id: entry.uuid ?? `${entry.timestamp ?? ''}-${entry.type ?? ''}-${entry.message.role}`,
        uuid: entry.uuid ?? null,
        role: entry.message.role,
        content: [{ type: 'text', text: isUser ? cliPromptText(rawContentValue) : rawContentValue }],
        timestamp: entry.timestamp ?? new Date().toISOString(),
        is_sidechain: entry.isSidechain ?? false,
        parent_uuid: entry.parentUuid ?? null,
        ...compact,
        ...clientId,
      }
    }
    const rawContent: unknown[] = rawContentValue
    const content: MessageContent[] = rawContent.flatMap((block): MessageContent[] => {
      const b = block as Record<string, unknown>
      if (b.type === 'text' && typeof b.text === 'string') {
        return [{ type: 'text', text: isUser ? cliPromptText(b.text) : b.text }]
      }
      if (b.type === 'thinking' && typeof b.thinking === 'string') {
        return [{ type: 'thinking', thinking: b.thinking, signature: typeof b.signature === 'string' ? b.signature : undefined }]
      }
      if (b.type === 'tool_use' && typeof b.name === 'string') {
        return [{
          type: 'tool_use',
          id: typeof b.id === 'string' ? b.id : undefined,
          name: b.name,
          input: (b.input as Record<string, unknown>) ?? {},
        }]
      }
      if (b.type === 'tool_result') {
        const content = typeof b.content === 'string' ? b.content : JSON.stringify(b.content)
        return [{
          type: 'tool_result',
          toolUseId: typeof b.tool_use_id === 'string' ? b.tool_use_id : undefined,
          toolName: '',
          content,
          isError: b.is_error === true,
        }]
      }
      return []
    })

    return {
      id: entry.uuid ?? `${entry.timestamp ?? ''}-${entry.type ?? ''}-${entry.message?.role ?? ''}`,
      uuid: entry.uuid ?? null,
      role: entry.message.role,
      content,
      timestamp: entry.timestamp ?? new Date().toISOString(),
      is_sidechain: entry.isSidechain ?? false,
      parent_uuid: entry.parentUuid ?? null,
      messageIndex: typeof seq === 'number' ? seq : undefined,
      ...compact,
      ...clientId,
    }
  } catch {
    return null
  }
}

export function useConversationStream(
  serverId: string,
  sessionId: string | null,
  conversationId: string,
) {
  const [liveMessages, setLiveMessages] = useState<Message[]>([])
  const seenIds = useRef(new Set<string>())
  const heldRef = useRef(false)
  const isFocused = useIsFocused()
  const streamKey = `${serverId}\0${sessionId ?? ''}\0${conversationId}`
  const [liveKey, setLiveKey] = useState(streamKey)
  if (liveKey !== streamKey) {
    setLiveKey(streamKey)
    setLiveMessages([])
  }

  const holdStream = useCallback(() => {
    if (!serverId || !sessionId || heldRef.current) return
    heldRef.current = true
    wsManager.acquireSession?.(serverId, sessionId)
  }, [serverId, sessionId])

  const dropStream = useCallback(() => {
    if (!heldRef.current) return
    heldRef.current = false
    if (sessionId) wsManager.releaseSession?.(serverId, sessionId)
  }, [serverId, sessionId])

  useFocusEffect(
    useCallback(() => {
      holdStream()
      return () => dropStream()
    }, [holdStream, dropStream]),
  )

  useEffect(() => {
    seenIds.current.clear()
  }, [streamKey])

  useEffect(() => {
    if (!serverId || !sessionId || !isFocused) return

    holdStream()

    // Singular per-line frame. Old/codex servers send only this. Double-parse
    // with the plural frame below is accepted: on modern servers the plural
    // (seq-carrying) copy arrives first and wins the seenIds race, so the
    // singular dedupes away after parsing. Do NOT drop this subscription to
    // avoid the double-parse — it is the old-server/codex fallback; without it
    // a pre-#202 server leaves the overlay completely empty.
    const unsub = wsManager.getClient(serverId)?.on('conversation_event', (msg) => {
      // wsManager.on uses a union type; cast is safe once Task 1 adds the type
      const evt = msg as { type: 'conversation_event'; sessionId: string; line: string }
      if (evt.sessionId !== sessionId) return
      const message = parseLineToMessage(evt.line)
      if (!message) return
      if (seenIds.current.has(message.id)) return
      seenIds.current.add(message.id)
      setLiveMessages((prev) => [...prev, message])
    })

    // Additive batched frame (streamer #202): carries seqs so live messages get
    // a real message_index. Same sessionId filter as the singular handler.
    const unsubBatch = wsManager.getClient(serverId)?.on('conversation_events', (msg) => {
      const evt = msg as { type: 'conversation_events'; sessionId: string; lines: string[]; seqs?: (number | null)[] }
      if (evt.sessionId !== sessionId) return
      const next: Message[] = []
      for (let i = 0; i < evt.lines.length; i++) {
        const message = parseLineToMessage(evt.lines[i], evt.seqs?.[i] ?? null)
        if (!message) continue
        if (seenIds.current.has(message.id)) continue
        seenIds.current.add(message.id)
        next.push(message)
      }
      if (next.length > 0) setLiveMessages((prev) => [...prev, ...next])
    })

    return () => {
      unsub?.()
      unsubBatch?.()
      dropStream()
    }
  }, [serverId, sessionId, conversationId, holdStream, dropStream, isFocused])

  return { liveMessages }
}
