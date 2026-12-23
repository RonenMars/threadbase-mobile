import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import { usePreventRemove } from 'expo-router/react-navigation'
import { clientLog } from '@/lib/clientLog'
import { backSwipeTrace } from '@/lib/sendTrace'
import {
  applySessionLeaveAction,
  coerceSessionLeaveAction,
  decideSessionLeave,
  type AppliedSessionLeaveAction,
  type LeaveActionOutcome,
  type LeaveSessionSnapshot,
} from '@/lib/sessionLeavePolicy'
import { wsManager } from '@/services/ws-client'
import { useSettingsStore } from '@/stores/settings'
import { takeLiveSurfaceNavigation } from '@/lib/liveSurfaceNavigation'

export interface SessionLeaveNavigation {
  dispatch: (action: { type: string }) => void
}

// What to do once the screen is allowed to be removed. 'home' is every path
// the user reached by choosing to leave; 'action' replays a navigation this
// guard intercepted but has no opinion about (the automatic replacement that
// swaps a starting session's placeholder id for its real one).
//
// These cannot be one mechanism. `router.replace('/')` produces a REPLACE
// aimed at the ROOT stack and carrying no `source`, so the router falls back
// to that stack's focused route. Re-dispatching it through this screen's
// navigation stamps `source` with the session route's key — a key the root
// stack has never heard of — and StackRouter answers null: the action is
// dropped in silence, and every leave option left the user on the session
// screen. Going home has to go through the router, not through a replay.
type LeaveContinuation =
  | { kind: 'home' }
  | { kind: 'action'; action: { type: string } }
  | { kind: 'liveNav'; run: () => void }

// 'navigating' spans the gap between a successful leave action and the
// navigation it queued actually being dispatched — on iOS that gap is a real
// wait (the native modal's dismiss, or the bounded fallback below). The screen
// reads `isLeaving` to suppress its own history redirect, and treating that gap
// as 'idle' is what let a killed session redirect to /conversation/<id> before
// the guard's own navigation home landed.
export type SessionLeavePhase = 'idle' | 'pending' | 'navigating' | 'error' | 'errorAcked'

// 'open' while the Keep running notice counts down; 'confirmed' once it left,
// so the notice, not the options modal, carries the pending render after it.
export type LeaveNoticeState = 'open' | 'confirmed' | null

function readLeaveSetting(): unknown {
  const store = useSettingsStore as typeof useSettingsStore & {
    getState?: () => { sessionLeaveAction?: unknown }
  }
  return store.getState?.()?.sessionLeaveAction
}

function persistLeaveSetting(action: AppliedSessionLeaveAction): void {
  const store = useSettingsStore as typeof useSettingsStore & {
    getState?: () => { setSessionLeaveAction?: (v: AppliedSessionLeaveAction) => void }
  }
  store.getState?.()?.setSessionLeaveAction?.(action)
}

async function sendHoldSession(serverId: string, sessionId: string): Promise<boolean> {
  const result = await wsManager.holdSessionWaitingInput(serverId, sessionId)
  // `null` means no ack arrived (disconnected socket, old streamer, or a lost
  // frame) — the server-contract rule is degrade, not error, so this is a
  // soft success, not a failure the user needs to see.
  if (result === null) {
    clientLog.info('session', 'kill-on-idle sent without ack (degraded)', { serverId, sessionId })
    return true
  }
  return result.ok
}

export function useSessionLeaveGuard(opts: {
  navigation: SessionLeaveNavigation
  navigateHome: () => void
  serverId: string
  sessionId: string | undefined
  session: LeaveSessionSnapshot | null | undefined
  isPending: boolean
  skipInitialReplace?: boolean
  stopSessionMutateAsync: () => Promise<unknown>
}): {
  leaveModalVisible: boolean
  leaveNotice: LeaveNoticeState
  leavePhase: SessionLeavePhase
  isLeaving: boolean
  cancelLeave: () => void
  confirmLeave: (choice: AppliedSessionLeaveAction, remember: boolean) => void
  dismissLeaveError: () => void
  onModalDismiss: () => void
  swipeBackBlocked: boolean
} {
  const {
    navigation,
    navigateHome,
    serverId,
    sessionId,
    session,
    isPending,
    skipInitialReplace = false,
    stopSessionMutateAsync,
  } = opts
  const [leaveModalVisible, setLeaveModalVisible] = useState(false)
  const [leavePhase, setLeavePhase] = useState<SessionLeavePhase>('idle')
  const [continuation, setContinuation] = useState<LeaveContinuation | null>(null)
  const [leaveNotice, setLeaveNotice] = useState<LeaveNoticeState>(null)
  const leaveSetting = useSettingsStore((s) => s.sessionLeaveAction)
  const skipNotice = useSettingsStore((s) => s.skipLeaveNotice)
  const [promptsAtEntry, setPromptsAtEntry] = useState<number | undefined>(undefined)
  if (session && promptsAtEntry === undefined) setPromptsAtEntry(session.promptCount ?? 0)
  // One-shot, armed at mount and disarmed by the first REPLACE — not on a timer:
  // the automatic replacement lands whenever session_ready arrives, which can be
  // long after the screen mounted.
  const skipInitialReplaceRef = useRef(skipInitialReplace)
  const modalVisibleRef = useRef(false)
  const leavePhaseRef = useRef<SessionLeavePhase>('idle')
  // Mirrors whether the native <Modal> (options, pending, or error) is
  // currently up, independent of the React state that drives it — see
  // finishLeave for why this needs to survive past the state flip that
  // starts the modal's close animation.
  const modalIsShowingRef = useRef(false)
  const pendingHomeRef = useRef(false)
  const dismissFallbackRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sessionRef = useRef(session)
  const stopRef = useRef(stopSessionMutateAsync)
  const navRef = useRef(navigation)
  const homeRef = useRef(navigateHome)
  useEffect(() => {
    sessionRef.current = session
  }, [session])
  useEffect(() => {
    stopRef.current = stopSessionMutateAsync
  }, [stopSessionMutateAsync])
  useEffect(() => {
    navRef.current = navigation
  }, [navigation])
  useEffect(() => {
    homeRef.current = navigateHome
  }, [navigateHome])
  useEffect(() => {
    leavePhaseRef.current = leavePhase
  }, [leavePhase])

  const proceed = useCallback((next: LeaveContinuation) => {
    setLeavePhase('idle')
    setContinuation(next)
  }, [])

  // navigation.dispatch() fired while the native <Modal> is still mid-dismiss
  // can be silently dropped by iOS UIKit — the app looked like it needed a
  // second back press to actually leave. Defer to the modal's real onDismiss
  // (fired once the close animation has genuinely finished) whenever one was
  // showing. Android's Modal has no equivalent race and never calls
  // onDismiss, so it stays on the immediate path.
  //
  // onDismiss is not fully reliable in practice (confirmed on-device on a
  // build that already had the onDismiss-only version of this fix: "Leave
  // it" could still hang past the first back press). Rather than chase the
  // exact RN/UIKit timing further blind, arm a bounded fallback alongside
  // it — whichever fires first wins, so a missing onDismiss degrades to a
  // short delay instead of a stuck screen.
  const DISMISS_FALLBACK_MS = 400

  // How long the modal waits for the server's answer before letting the user
  // go anyway. The answer is not what makes a leave action stick: a kill is
  // durable the moment `POST /stop` reaches the streamer, and what drives the
  // screen to history is the WS `session_update` — which lands while this card
  // is still spinning (seen 2026-09-12: "Session ended" rendered behind a
  // "Sending…" card for ~10 s). Every `/stop` the streamer has served returned
  // in under 100 ms, so a response still missing after this window is stuck on
  // the network leg (a cold connection after foreground, an e2ee context
  // rollover), not on the kill. A failure that arrives after the grace shows
  // no error card — that is the trade for not holding the user on a spinner.
  const LEAVE_ACK_GRACE_MS = 1500
  const clearDismissFallback = useCallback(() => {
    if (dismissFallbackRef.current) {
      clearTimeout(dismissFallbackRef.current)
      dismissFallbackRef.current = null
    }
  }, [])

  const liveNavRef = useRef(false)

  const finishLeave = useCallback(() => {
    if (liveNavRef.current) return
    if (Platform.OS === 'ios' && modalIsShowingRef.current) {
      pendingHomeRef.current = true
      clearDismissFallback()
      dismissFallbackRef.current = setTimeout(() => {
        dismissFallbackRef.current = null
        if (!pendingHomeRef.current) return
        pendingHomeRef.current = false
        modalIsShowingRef.current = false
        proceed({ kind: 'home' })
      }, DISMISS_FALLBACK_MS)
      return
    }
    modalIsShowingRef.current = false
    proceed({ kind: 'home' })
  }, [proceed, clearDismissFallback])

  const onModalDismiss = useCallback(() => {
    clearDismissFallback()
    modalIsShowingRef.current = false
    if (!pendingHomeRef.current) return
    pendingHomeRef.current = false
    proceed({ kind: 'home' })
  }, [proceed, clearDismissFallback])

  useEffect(() => clearDismissFallback, [clearDismissFallback])

  const runLeaveAction = useCallback(
    async (choice: AppliedSessionLeaveAction) => {
      if (!sessionId) return
      // No special-case shortcut for 'leave': it must go through this same
      // await (applySessionLeaveAction resolves it instantly with no server
      // call) so the Modal's `visible` prop gets a render commit where it's
      // still true via the 'pending' phase, instead of flipping straight to
      // false in the same synchronous tick as this button's own press —
      // that immediate flip is what let iOS drop the native onDismiss and
      // strand the deferred navigation (kill/kill_on_idle never hit this
      // because their real await already provided that gap).
      modalIsShowingRef.current = true
      setLeavePhase('pending')
      let graceTimer: ReturnType<typeof setTimeout> | undefined
      const outcome = await Promise.race<LeaveActionOutcome | 'grace'>([
        applySessionLeaveAction({
          action: choice,
          stopSession: async () => {
            await stopRef.current()
          },
          sendHold: () => sendHoldSession(serverId, sessionId),
        }),
        new Promise<'grace'>((resolve) => {
          graceTimer = setTimeout(() => resolve('grace'), LEAVE_ACK_GRACE_MS)
        }),
      ])
      clearTimeout(graceTimer)
      if (outcome === 'grace' || outcome.ok) {
        setLeavePhase('navigating')
        finishLeave()
        return
      }
      clientLog.info('session', 'leave action failed', { sessionId, serverId, applied: outcome.applied })
      setLeavePhase('error')
    },
    [serverId, sessionId, finishLeave],
  )

  // Disarmed whenever back would leave anyway, so the iOS swipe works there too.
  const shouldPreventRemove =
    !continuation &&
    (leavePhase !== 'idle' ||
      (!isPending &&
        Boolean(sessionId) &&
        decideSessionLeave({ session, setting: leaveSetting, promptsAtEntry, skipNotice }).kind !== 'none'))
  useEffect(() => {
    backSwipeTrace('guard.blocked', {
      blocked: shouldPreventRemove,
      status: session?.status ?? 'none',
      ptyAttached: session?.ptyAttached === true,
      setting: leaveSetting,
      phase: leavePhase,
    })
  }, [shouldPreventRemove, session?.status, session?.ptyAttached, leaveSetting, leavePhase])
  usePreventRemove(shouldPreventRemove, ({ data }) => {
    if (!sessionId) return
    backSwipeTrace('preventRemove.hit', { action: data.action.type, status: sessionRef.current?.status ?? 'none' })

    clientLog.info('liveNav', 'preventRemove', {
      sessionId,
      action: data.action.type,
      shouldPreventRemove,
      leavePhase: leavePhaseRef.current,
    })
    const liveNav = takeLiveSurfaceNavigation()
    if (liveNav) {
      clientLog.info('liveNav', 'bypass leave gate', { sessionId, action: data.action.type })
      liveNavRef.current = true
      pendingHomeRef.current = false
      clearDismissFallback()
      modalVisibleRef.current = false
      modalIsShowingRef.current = false
      setLeaveModalVisible(false)
      setLeaveNotice(null)
      setLeavePhase('idle')
      proceed({ kind: 'liveNav', run: liveNav })
      return
    }

    // An acknowledged error means the user already saw it and this back
    // press (or swipe) is the "now take me home" the spec asks for — skip
    // the leave-options modal entirely, this choice was already made.
    if (leavePhaseRef.current === 'errorAcked') {
      proceed({ kind: 'home' })
      return
    }
    // Still sending the action, or the error hasn't been acknowledged yet:
    // swallow the back press rather than re-opening the modal underneath it.
    if (leavePhaseRef.current !== 'idle') return

    // Confirmed and waiting on the native modal's real dismiss (finishLeave).
    // The 'navigating' phase already swallows this one press above; the ref is
    // the belt-and-braces version, because a stray back press here would re-run
    // decideSessionLeave and could re-open the modal underneath the one still
    // animating out.
    if (pendingHomeRef.current) return

    if (modalVisibleRef.current) return

    if (skipInitialReplaceRef.current && data.action.type === 'REPLACE') {
      skipInitialReplaceRef.current = false
      proceed({ kind: 'action', action: data.action })
      return
    }

    const decision = decideSessionLeave({
      session: sessionRef.current,
      setting: coerceSessionLeaveAction(readLeaveSetting()),
      promptsAtEntry,
      skipNotice,
    })

    if (decision.kind === 'none') {
      proceed({ kind: 'action', action: data.action })
      return
    }

    if (decision.kind === 'apply' && decision.action !== 'leave') {
      void runLeaveAction(decision.action)
      return
    }

    modalVisibleRef.current = true
    modalIsShowingRef.current = true
    clientLog.info('liveNav', 'leave gate', {
      sessionId,
      action: data.action.type,
      decision,
    })
    if (decision.kind === 'apply') setLeaveNotice('open')
    else setLeaveModalVisible(true)
  })

  // navRef, not navigation: the screen passes a fresh { dispatch } object every
  // render, so depending on it here would re-dispatch the same action on every
  // subsequent render until the screen unmounts.
  useEffect(() => {
    if (!continuation) return
    if (continuation.kind === 'home') {
      homeRef.current()
      return
    }
    if (continuation.kind === 'liveNav') {
      continuation.run()
      return
    }
    navRef.current.dispatch(continuation.action)
  }, [continuation])

  const cancelLeave = useCallback(() => {
    modalVisibleRef.current = false
    modalIsShowingRef.current = false
    setLeaveModalVisible(false)
  }, [])

  const confirmLeave = useCallback(
    (choice: AppliedSessionLeaveAction, remember: boolean) => {
      if (remember) persistLeaveSetting(choice)
      modalVisibleRef.current = false
      setLeaveModalVisible(false)
      setLeaveNotice((notice) => (notice ? 'confirmed' : null))
      void runLeaveAction(choice)
    },
    [runLeaveAction],
  )

  const dismissLeaveError = useCallback(() => {
    // No dispatch happens here — the user's next back press (a real gesture,
    // not a programmatic one) is what navigates, well after this card's
    // close animation finishes, so there is no dismiss race to defer for.
    modalIsShowingRef.current = false
    setLeavePhase('errorAcked')
  }, [])

  return {
    leaveModalVisible,
    leaveNotice,
    leavePhase,
    isLeaving: leavePhase !== 'idle' || continuation != null,
    cancelLeave,
    confirmLeave,
    dismissLeaveError,
    onModalDismiss,
    // native-stack leaves the iOS edge-swipe enabled while removal is prevented;
    // the swipe then pops the screen natively and the guard refuses it in JS.
    // The screen switches the gesture off with this instead.
    swipeBackBlocked: shouldPreventRemove,
  }
}
