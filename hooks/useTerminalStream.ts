import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { useFocusEffect, useIsFocused } from 'expo-router'
import { useQuery } from '@tanstack/react-query'
import { wsManager } from '@/services/ws-client'
import { useSettingsStore } from '@/stores/settings'
import { createApiForServer, NotFoundError } from '@/services/api-client'
import { QUERY_GC_TIME } from '@/services/query-client'
import { VirtualTerminal, type TerminalRun } from '@/services/virtual-terminal'
import { dropGhostPromptLine } from '@/lib/terminalChrome'
import type { ProviderName } from '@/constants/providers'
import type { ParseConfidence } from '@/lib/renderConfidence'
import type { TerminalPrompt } from '@/lib/splitTerminalView'

export type TerminalLine = string

interface TerminalHistoryResponse {
  output?: string
  lines?: string[]
}


const EMPTY_HISTORY: TerminalHistoryResponse = { output: '' }
const TERMINAL_REPLAY_TIMEOUT_MS = 2000
// If no WS message of any kind arrives for this long, the connection is
// probably dead without having fired onclose (iOS silently kills TCP while
// the app is in the foreground). Force a reconnect so streaming resumes.
//
// "Any kind" is load-bearing: a WebSocket protocol ping never reaches JS, so
// the only thing that proves an idle socket alive is an app-level frame such
// as the streamer's `{ type: 'ping' }`, sent every 30 s. This window must stay
// longer than that cadence, or every idle session redials on schedule — and on
// a pinned server each redial is a Noise handshake against a five-per-minute
// budget (#946).
const WS_SILENCE_TIMEOUT_MS = 45_000

export function useTerminalStream(
  serverId: string,
  sessionId: string,
  skipLiveStream = false,
  provider?: ProviderName | string | null,
  promptSuggestion?: string | null,
) {
  const maxLines = useSettingsStore((s) => s.terminalMaxLines)
  const [lines, setLines] = useState<TerminalLine[]>([])
  // Only the rows drawn since the last full clear — what the transcript join
  // splits on. `lines` also carries the history kept from before the clears.
  const [frameLines, setFrameLines] = useState<TerminalLine[]>([])
  const [lineStyles, setLineStyles] = useState<ReadonlyMap<string, readonly TerminalRun[]>>(() => new Map())
  const [parseConfidence, setParseConfidence] = useState<ParseConfidence>('high')
  const [isStreaming, setIsStreaming] = useState(false)
  // Ground-truth set of texts the streamer wrote to the PTY, normalized (trim).
  // Lets the renderer positively identify user-owned lines instead of guessing.
  // Empty when the streamer is old (no user_message / replay.userMessages) →
  // the caller falls back to the `❯ <text>` heuristic.
  const [userMessageTexts, setUserMessageTexts] = useState<Set<string>>(() => new Set())
  // The same prompts in submit order with their timestamps: the transcript /
  // live-frame join anchors on the latest one (lib/splitTerminalView.ts). The
  // Set above answers "is this row a prompt?"; this answers "which prompt
  // opened the current turn?", which a Set cannot.
  const [prompts, setPrompts] = useState<TerminalPrompt[]>([])

  const addUserMessages = useCallback((entries: TerminalPrompt[]) => {
    const next = entries
      .map((e) => ({ text: e.text.trim(), ts: e.ts }))
      .filter((e) => e.text.length > 0)
    if (next.length === 0) return
    setUserMessageTexts((prev) => {
      const merged = new Set(prev)
      for (const e of next) merged.add(e.text)
      return merged.size === prev.size ? prev : merged
    })
    setPrompts((prev) => {
      const seen = new Set(prev.map((p) => `${p.ts}\u0000${p.text}`))
      const fresh = next.filter((e) => !seen.has(`${e.ts}\u0000${e.text}`))
      if (fresh.length === 0) return prev
      return [...prev, ...fresh].sort((a, b) => a.ts - b.ts)
    })
  }, [])
  const vtRef = useRef<VirtualTerminal | null>(null)
  if (vtRef.current === null) {
    vtRef.current = new VirtualTerminal()
  }
  // Track whether terminal_replay has been received to avoid firing the HTTP fallback
  const replayReceivedRef = useRef(false)
  // Track whether history has been fed (from replay or HTTP) to avoid double-feeding
  const historyFedRef = useRef(false)
  // Last terminal_output seq accepted for the current session/connection
  // generation. A stale frame from a superseded WS connection can otherwise
  // land after a reconnect reset; any terminal_output whose seq isn't
  // greater than this is dropped instead of being fed to the VT. Reset to 0
  // alongside the other per-session refs; baselined from terminal_replay's
  // seq (undefined when the streamer predates this field, or via the HTTP
  // fallback, which carries no seq — the guard then never rejects).
  const lastSeqRef = useRef(0)
  const heldRef = useRef(false)
  const isFocused = useIsFocused()

  const holdStream = useCallback(() => {
    if (skipLiveStream || !serverId || !sessionId || heldRef.current) return
    heldRef.current = true
    wsManager.acquireSession?.(serverId, sessionId)
  }, [serverId, sessionId, skipLiveStream])

  const dropStream = useCallback(() => {
    if (!heldRef.current) return
    heldRef.current = false
    wsManager.releaseSession?.(serverId, sessionId)
  }, [serverId, sessionId])

  useFocusEffect(
    useCallback(() => {
      holdStream()
      return () => dropStream()
    }, [holdStream, dropStream]),
  )

  // HTTP fallback query — disabled by default, enabled only when WS replay times out
  const [httpFallbackEnabled, setHttpFallbackEnabled] = useState(false)

  function publishLines() {
    const vt = vtRef.current!
    const confidence = vt.getParseConfidence()
    setParseConfidence(confidence)
    // Low parse confidence → raw lines so we never present chrome-filtered
    // output as if normalization were authoritative.
    const raw = confidence === 'low'
    setLines(raw ? vt.getRawLines() : vt.getLines())
    setFrameLines(raw ? vt.getFrameRawLines() : vt.getFrameLines())
    setLineStyles(vt.getLineStyles())
  }

  const historyQuery = useQuery({
    queryKey: ['terminal-output', serverId, sessionId],
    queryFn: async () => {
      const api = createApiForServer(serverId)
      try {
        return await api.get<TerminalHistoryResponse>(`/api/sessions/${sessionId}/output`)
      } catch (err) {
        // Older streamers 404 when the PTY isn't tracked (e.g. orphaned after a
        // restart). Treat as no buffered output rather than surfacing an error.
        if (err instanceof NotFoundError) return EMPTY_HISTORY
        throw err
      }
    },
    enabled: Boolean(serverId && sessionId) && httpFallbackEnabled,
    gcTime: QUERY_GC_TIME,
    meta: { persist: false },
  })

  function feedHistory(raw: string, baselineSeq = 0, archived: string[] = []) {
    if (historyFedRef.current) return
    historyFedRef.current = true
    lastSeqRef.current = baselineSeq
    vtRef.current!.reset()
    vtRef.current!.setProvider(provider)
    vtRef.current!.seedArchive(archived)
    setLines([])
    setFrameLines([])
    vtRef.current!.feed(raw)
    publishLines()
  }

  // Feed HTTP fallback history whenever it loads (only if replay wasn't received)
  useEffect(() => {
    const data = historyQuery.data
    if (!data) return
    if (replayReceivedRef.current) return
    let raw: string
    if (Array.isArray(data)) {
      raw = (data as unknown as string[]).join('')
    } else if (data.lines) {
      raw = data.lines.join('\n')
    } else if (data.output) {
      raw = data.output
    } else {
      return
    }
    feedHistory(raw)
    // feedHistory is a local closure that only reads refs + maxLines; keying on
    // [historyQuery.data, maxLines] captures all behavioural inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [historyQuery.data, maxLines])

  useEffect(() => {
    // Reset state when sessionId changes
    vtRef.current!.reset()
    replayReceivedRef.current = false
    historyFedRef.current = false
    lastSeqRef.current = 0
    queueMicrotask(() => {
      setLines([])
      setFrameLines([])
      setParseConfidence('high')
      setHttpFallbackEnabled(false)
      setUserMessageTexts(new Set())
      setPrompts([])
    })
  }, [serverId, sessionId])

  useEffect(() => {
    vtRef.current?.setProvider(provider)
    if (historyFedRef.current || lines.length > 0) {
      publishLines()
    }
    // Re-apply chrome filter when provider identity arrives after first paint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider])

  useEffect(() => {
    if (skipLiveStream || !isFocused) return

    let idleTimer: ReturnType<typeof setTimeout>
    let fallbackTimer: ReturnType<typeof setTimeout> | null = null
    let silenceTimer: ReturnType<typeof setTimeout> | null = null
    let unsubOutput: (() => void) | null = null
    let unsubReplay: (() => void) | null = null
    let unsubUserMessage: (() => void) | null = null
    let unsubWildcard: (() => void) | null = null
    let unsubResize: (() => void) | null = null

    function resetSilenceTimer() {
      if (silenceTimer) clearTimeout(silenceTimer)
      silenceTimer = setTimeout(() => {
        // No WS traffic for WS_SILENCE_TIMEOUT_MS — the connection is likely
        // dead without having fired onclose (iOS silently kills TCP). Force a
        // reconnect so the backoff machinery re-subscribes and resumes streaming.
        wsManager.forceReconnect(serverId)
        // Re-arm: if the forced redial also dies silently (no message, no
        // 'connected' event), keep retrying instead of going dark after one shot.
        resetSilenceTimer()
      }, WS_SILENCE_TIMEOUT_MS)
    }

    function sendSubscribeAndWaitForReplay() {
      const client = wsManager.getClient(serverId)
      if (!client) return

      // Send subscribe_session — server will unicast terminal_replay back
      client.send({ type: 'subscribe_session', sessionId })

      // Listen for terminal_replay (unicast from server)
      unsubReplay?.()
      unsubReplay = client.on('terminal_replay', (msg) => {
        if (msg.type !== 'terminal_replay' || msg.sessionId !== sessionId) return
        // A card-parked session can replay only blank ring-buffer rows. Treating
        // that as a successful load latches replayReceivedRef and disarms the
        // HTTP fallback, stranding the terminal blank even though /output holds
        // the full transcript. Only accept a replay that carries content; leave
        // the fallback timer armed otherwise so /output fills the screen.
        const hasContent = msg.lines.some((line) => line.trim().length > 0)
        if (!hasContent) return
        // Before feeding: the replayed screen is decoded against this height,
        // so adopting it afterwards would leave the first paint misplaced.
        if (msg.rows != null) vtRef.current?.setViewportRows(msg.rows)
        replayReceivedRef.current = true
        if (fallbackTimer) {
          clearTimeout(fallbackTimer)
          fallbackTimer = null
        }
        if (msg.userMessages) addUserMessages(msg.userMessages)
        // Rows the streamer kept from before its render terminal's last full
        // clear come first. They are history, not screen: feeding them as
        // screen would put them in the live frame, where the transcript join
        // would show them a second time. Absent on older streamers → none.
        const archivedCount = Math.min(Math.max(msg.archivedLineCount ?? 0, 0), msg.lines.length)
        feedHistory(
          msg.lines.slice(archivedCount).join('\n'),
          msg.seq ?? 0,
          msg.lines.slice(0, archivedCount),
        )
      })

      // Start fallback timer — if no terminal_replay within 2s, fall back to HTTP
      if (fallbackTimer) clearTimeout(fallbackTimer)
      fallbackTimer = setTimeout(() => {
        if (!replayReceivedRef.current) {
          setHttpFallbackEnabled(true)
        }
      }, TERMINAL_REPLAY_TIMEOUT_MS)
    }

    function subscribeOutput() {
      unsubOutput?.()
      const client = wsManager.getClient(serverId)
      if (!client) return
      unsubOutput = client.on('terminal_output', (msg) => {
        if (msg.type !== 'terminal_output' || msg.sessionId !== sessionId) return
        // A stale frame from a superseded connection can arrive after a
        // reconnect reset baselined lastSeqRef higher — drop it rather than
        // feeding it out of order. Streamers that omit seq (older versions)
        // never trip this: seq stays undefined and the check is skipped.
        if (msg.seq != null && msg.seq <= lastSeqRef.current) return
        if (msg.seq != null) lastSeqRef.current = msg.seq

        setIsStreaming(true)
        vtRef.current!.feed(msg.data)
        publishLines()

        clearTimeout(idleTimer)
        idleTimer = setTimeout(() => setIsStreaming(false), 1500)
      })
    }

    function subscribeResize() {
      unsubResize?.()
      const client = wsManager.getClient(serverId)
      if (!client) return
      // Rare — only a locally attached terminal asks for a resize — but until
      // it is adopted every absolute row address in the stream resolves against
      // the old viewport height, which renders the screen as garbage.
      unsubResize = client.on('terminal_resize', (msg) => {
        if (msg.type !== 'terminal_resize' || msg.sessionId !== sessionId) return
        vtRef.current?.setViewportRows(msg.rows)
      })
    }

    function subscribeUserMessage() {
      unsubUserMessage?.()
      const client = wsManager.getClient(serverId)
      if (!client) return
      unsubUserMessage = client.on('user_message', (msg) => {
        if (msg.type !== 'user_message' || msg.sessionId !== sessionId) return
        addUserMessages([{ text: msg.text, ts: msg.ts }])
      })
    }

    function subscribeWildcard() {
      unsubWildcard?.()
      const client = wsManager.getClient(serverId)
      if (!client) return
      // Any inbound message — including server pings — resets the silence timer.
      unsubWildcard = client.on('*', () => resetSilenceTimer())
    }

    sendSubscribeAndWaitForReplay()
    subscribeOutput()
    subscribeResize()
    subscribeUserMessage()
    subscribeWildcard()
    resetSilenceTimer()
    holdStream()

    // Re-subscribe on reconnect. This handles two cases:
    //   1. Client didn't exist yet when this effect ran (React runs child
    //      effects before parent, so _layout.tsx's wsManager.connect() may
    //      not have fired yet).
    //   2. wsManager.connect() created a new WSClient after reconnect.
    // In both cases, the first 'connected' event on the new client re-binds
    // the listeners and re-sends subscribe_session.
    const unsubStatus = wsManager.onAnyStatusChange((sid, status) => {
      if (sid !== serverId || status !== 'connected') return
      replayReceivedRef.current = false
      historyFedRef.current = false
      sendSubscribeAndWaitForReplay()
      subscribeOutput()
      subscribeResize()
      subscribeUserMessage()
      subscribeWildcard()
      resetSilenceTimer()
    })

    return () => {
      unsubOutput?.()
      unsubReplay?.()
      unsubUserMessage?.()
      unsubWildcard?.()
      unsubResize?.()
      unsubStatus()
      clearTimeout(idleTimer)
      if (fallbackTimer) clearTimeout(fallbackTimer)
      if (silenceTimer) clearTimeout(silenceTimer)
      dropStream()
    }
    // feedHistory is a local closure that only reads refs + maxLines (already
    // in deps); excluding it avoids re-subscribing on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverId, sessionId, maxLines, skipLiveStream, holdStream, dropStream, isFocused])

  const clear = useCallback(() => {
    vtRef.current!.reset()
    setLines([])
    setFrameLines([])
    setParseConfidence('high')
  }, [])

  const visibleLines = useMemo(
    () => dropGhostPromptLine(lines, promptSuggestion),
    [lines, promptSuggestion],
  )
  const visibleFrameLines = useMemo(
    () => dropGhostPromptLine(frameLines, promptSuggestion),
    [frameLines, promptSuggestion],
  )

  return {
    lines: visibleLines,
    frameLines: visibleFrameLines,
    lineStyles,
    isStreaming,
    userMessageTexts,
    prompts,
    parseConfidence,
    isLoadingHistory: historyQuery.isPending && httpFallbackEnabled,
    clear,
  }
}
