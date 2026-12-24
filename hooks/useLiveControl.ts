import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState } from 'react-native'
import {
  endsConnection,
  type LiveControlStatus,
  type LiveKey,
  type LiveLease,
  liveProblemFor,
  type LiveProblem,
  type LiveScreen,
  newOperationId,
} from '@/lib/liveControl'
import { NetworkError, NotFoundError } from '@/services/api-client'
import {
  connectLive,
  disconnectLive,
  getLiveControlStatus,
  getLiveScreen,
  type LiveAction,
  renewLive,
  sendLiveInput,
} from '@/services/external-control'

/** How often the pane is re-read while the screen is open. The spec's active band is 0.5–1 s. */
export const LIVE_SCREEN_POLL_MS = 1_000

export type LiveLoad = 'loading' | 'ready' | 'unsupported' | 'error'

export interface LiveControlState {
  load: LiveLoad
  status: LiveControlStatus | null
  screen: LiveScreen | null
  connected: boolean
  connecting: boolean
  sending: boolean
  revision: number
  problem: LiveProblem | null
}

function problemOf(err: Error): LiveProblem {
  if (err instanceof NotFoundError) return 'unavailable'
  if (err instanceof NetworkError) {
    // A write that never got a status back may still have reached tmux.
    if (err.status === undefined && err.code !== 'BAD_LEASE') return 'outcome_unknown'
    return liveProblemFor(err.code)
  }
  return 'failed'
}

/**
 * The Connect live screen's state: status, a polled pane snapshot, the
 * writer lease and its renewals, and the writes.
 *
 * Every write carries the revision and screen revision the user last saw, so
 * a pane that moved on since is refused rather than typed into. Nothing is
 * retried here. Leaving the screen or backgrounding the app releases the
 * lease; the agent keeps running on the desktop either way.
 */
export function useLiveControl(serverId: string, sessionId: string, opts: { pollMs?: number } = {}) {
  const pollMs = opts.pollMs ?? LIVE_SCREEN_POLL_MS
  const [state, setState] = useState<LiveControlState>({
    load: 'loading',
    status: null,
    screen: null,
    connected: false,
    connecting: false,
    sending: false,
    revision: 0,
    problem: null,
  })
  const lease = useRef<LiveLease | null>(null)
  const screenRef = useRef<LiveScreen | null>(null)
  const revisionRef = useRef(0)
  const renewTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)

  const patch = useCallback((p: Partial<LiveControlState>) => {
    if (mounted.current) setState((s) => ({ ...s, ...p }))
  }, [])

  const clearRenew = () => {
    if (renewTimer.current) clearTimeout(renewTimer.current)
    renewTimer.current = null
  }

  const dropLease = useCallback(() => {
    clearRenew()
    lease.current = null
    patch({ connected: false })
  }, [patch])

  const refreshStatus = useCallback(async () => {
    try {
      const status = await getLiveControlStatus(serverId, sessionId)
      revisionRef.current = status.bindingRevision
      patch({ status, load: 'ready', revision: status.bindingRevision })
      return status
    } catch (err) {
      patch({ load: err instanceof NotFoundError ? 'unsupported' : 'error' })
      return null
    }
  }, [patch, serverId, sessionId])

  const refreshScreen = useCallback(async () => {
    try {
      const screen = await getLiveScreen(serverId, sessionId)
      screenRef.current = screen
      patch({ screen })
    } catch (err) {
      const problem = problemOf(err instanceof Error ? err : new Error(String(err)))
      if (endsConnection(problem)) {
        dropLease()
        screenRef.current = null
        patch({ screen: null, problem })
        void refreshStatus()
      }
    }
  }, [dropLease, patch, refreshStatus, serverId, sessionId])

  const scheduleRenew = useCallback(
    (first: number) => {
      const arm = (ms: number) => {
        clearRenew()
        renewTimer.current = setTimeout(() => {
          const held = lease.current
          if (!held) return
          renewLive(serverId, sessionId, held)
            .then((next) => {
              if (lease.current?.leaseId !== held.leaseId) return
              lease.current = next
              arm(next.renewAfterMs)
            })
            .catch((err: Error) => {
              if (lease.current?.leaseId !== held.leaseId) return
              const problem = problemOf(err)
              // A dropped renew on a flaky network is not the end: try again
              // soon, and let the server's 30 s TTL decide.
              if (problem === 'outcome_unknown' || problem === 'failed') {
                arm(2_000)
                return
              }
              dropLease()
              patch({ problem })
              void refreshStatus()
            })
        }, ms)
      }
      arm(first)
    },
    [dropLease, patch, refreshStatus, serverId, sessionId],
  )

  const connect = useCallback(async () => {
    const bindingId = state.status?.bindingId
    if (!bindingId || lease.current) return
    patch({ connecting: true, problem: null })
    try {
      const next = await connectLive(serverId, sessionId, bindingId)
      lease.current = next
      revisionRef.current = next.revision
      patch({ connected: true, connecting: false, revision: next.revision })
      scheduleRenew(next.renewAfterMs)
      void refreshScreen()
    } catch (err) {
      patch({ connecting: false, problem: problemOf(err as Error) })
      void refreshStatus()
    }
  }, [patch, refreshScreen, refreshStatus, scheduleRenew, serverId, sessionId, state.status?.bindingId])

  const disconnect = useCallback(async () => {
    const held = lease.current
    dropLease()
    if (!held) return
    // Best effort: an unreleased lease lapses on the server after 30 s.
    await disconnectLive(serverId, sessionId, held).catch(() => undefined)
    void refreshStatus()
  }, [dropLease, refreshStatus, serverId, sessionId])

  const send = useCallback(
    async (action: LiveAction): Promise<boolean> => {
      const held = lease.current
      const screen = screenRef.current
      if (!held || !screen) return false
      patch({ sending: true, problem: null })
      try {
        const revision = await sendLiveInput(serverId, sessionId, {
          bindingId: held.bindingId,
          leaseId: held.leaseId,
          operationId: newOperationId(),
          expectedRevision: revisionRef.current,
          screenRevision: screen.screenRevision,
          action,
        })
        revisionRef.current = revision
        patch({ sending: false, revision })
        void refreshScreen()
        return true
      } catch (err) {
        const problem = problemOf(err as Error)
        patch({ sending: false, problem })
        if (endsConnection(problem)) {
          dropLease()
          void refreshStatus()
        } else if (problem === 'revision_changed') {
          void refreshStatus()
        }
        void refreshScreen()
        return false
      }
    },
    [dropLease, patch, refreshScreen, refreshStatus, serverId, sessionId],
  )

  const sendText = useCallback((text: string) => send({ type: 'text', text }), [send])
  const sendKey = useCallback((key: LiveKey) => send({ type: 'key', key }), [send])
  const dismissProblem = useCallback(() => patch({ problem: null }), [patch])

  useEffect(() => {
    mounted.current = true
    void refreshStatus()
    return () => {
      mounted.current = false
      const held = lease.current
      clearRenew()
      lease.current = null
      if (held) void disconnectLive(serverId, sessionId, held).catch(() => undefined)
    }
  }, [refreshStatus, serverId, sessionId])

  const canView = state.status?.canView === true
  useEffect(() => {
    if (!canView) return
    void refreshScreen()
    const timer = setInterval(() => void refreshScreen(), pollMs)
    return () => clearInterval(timer)
  }, [canView, pollMs, refreshScreen])

  // A phone in a pocket holds nothing: release on background.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active' && lease.current) void disconnect()
    })
    return () => sub.remove()
  }, [disconnect])

  return {
    ...state,
    refreshStatus,
    refreshScreen,
    connect,
    disconnect,
    sendText,
    sendKey,
    dismissProblem,
  }
}
