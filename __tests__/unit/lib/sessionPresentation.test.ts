import {
  deriveConversationPresentation,
  deriveSessionPresentation,
  failureTitleKind,
  historyConversationIdFor,
  isWorkingTurn,
  sessionMessageCount,
  sessionOpensAsHistory,
  sessionPhase,
  tierColorToken,
} from '@/lib/sessionPresentation'
import type { ExternalTurn } from '@/types/api'

function base(
  overrides: Partial<Parameters<typeof deriveSessionPresentation>[0]> & { status: string },
) {
  return {
    ptyAttached: true,
    ownership: 'managed' as const,
    ...overrides,
  }
}

describe('deriveSessionPresentation', () => {
  it('marks managed running / waiting as live with control', () => {
    expect(deriveSessionPresentation(base({ status: 'running' }))).toMatchObject({
      kind: 'managed_live',
      live: true,
      capabilities: { canSendInput: true, canCancel: true, isExternalOnly: false },
    })
    expect(deriveSessionPresentation(base({ status: 'waiting_input' })).statusLabel).toBe(
      'waiting',
    )
  })

  it('marks resumed live sessions distinctly', () => {
    expect(
      deriveSessionPresentation(
        base({ status: 'running', resumedFromConversationId: 'c1' }),
      ),
    ).toMatchObject({
      kind: 'resumed',
      live: true,
      capabilities: { canSendInput: true },
    })
  })

  it('marks external alive as external-only live', () => {
    expect(
      deriveSessionPresentation(
        base({
          status: 'idle',
          ownership: 'external',
          processLiveness: 'alive',
          ptyAttached: false,
        }),
      ),
    ).toMatchObject({
      kind: 'external_live',
      live: true,
      externalLive: true,
      capabilities: { isExternalOnly: true, canCancel: false },
    })
  })

  it('marks on_hold and completed/failed from runtime status strings', () => {
    expect(deriveSessionPresentation(base({ status: 'on_hold' })).kind).toBe('on_hold')
    expect(deriveSessionPresentation(base({ status: 'completed' })).kind).toBe('completed')
    expect(deriveSessionPresentation(base({ status: 'failed' })).statusLabel).toBe('failed')
  })

  it('marks gone external processes as stale', () => {
    expect(
      deriveSessionPresentation(
        base({
          status: 'idle',
          ownership: 'external',
          processLiveness: 'gone',
          ptyAttached: false,
        }),
      ).kind,
    ).toBe('stale')
  })

  it('marks historical ownership as resumable history', () => {
    expect(
      deriveSessionPresentation(
        base({
          status: 'idle',
          ownership: 'historical',
          ptyAttached: false,
        }),
      ),
    ).toMatchObject({
      kind: 'historical',
      statusLabel: 'historical',
      capabilities: { canResume: true, isExternalOnly: true },
    })
  })

  it('labels an interrupted historical session by what it was doing', () => {
    const historical = { status: 'idle', ownership: 'historical' as const, ptyAttached: false }
    expect(
      deriveSessionPresentation(base({ ...historical, interruptedStatus: 'running' })).statusLabel,
    ).toBe('interrupted')
    expect(
      deriveSessionPresentation(base({ ...historical, interruptedStatus: 'waiting_input' }))
        .statusLabel,
    ).toBe('interruptedWaiting')
  })

  it('keeps an interrupted session idle, resumable and grey', () => {
    expect(
      deriveSessionPresentation(
        base({
          status: 'idle',
          ownership: 'historical',
          ptyAttached: false,
          interruptedStatus: 'running',
        }),
      ),
    ).toMatchObject({
      kind: 'historical',
      live: false,
      externalLive: false,
      colorToken: 'idle',
      capabilities: { canResume: true, canSendInput: false, isExternalOnly: true },
    })
  })

  it('prefers lifecycle completed/failed over status idle', () => {
    expect(
      deriveSessionPresentation(
        base({ status: 'idle', ptyAttached: false, lifecycle: 'completed' }),
      ),
    ).toMatchObject({ kind: 'completed', live: false })
    expect(
      deriveSessionPresentation(
        base({
          status: 'idle',
          ptyAttached: false,
          lifecycle: 'failed',
          failureReason: 'boom',
        }),
      ).statusLabel,
    ).toBe('failed')
  })

  it('treats lifecycle resumable as historical (resume, external-only)', () => {
    expect(
      deriveSessionPresentation(
        base({ status: 'idle', ptyAttached: false, lifecycle: 'resumable' }),
      ),
    ).toMatchObject({
      kind: 'historical',
      live: false,
      capabilities: { canResume: true, isExternalOnly: true },
    })
  })

  it('reads lifecycle starting as its own badge, not the idle fallback', () => {
    expect(
      deriveSessionPresentation(
        base({ status: 'idle', ptyAttached: false, lifecycle: 'starting' }),
      ),
    ).toMatchObject({
      kind: 'starting',
      statusLabel: 'starting',
      live: false,
    })
  })

  it('degrades an unknown lifecycle instead of throwing', () => {
    expect(
      deriveSessionPresentation(
        // @ts-expect-error — a newer streamer can emit a lifecycle this build has never heard of
        base({ status: 'idle', ptyAttached: false, lifecycle: 'quarantined' }),
      ),
    ).toMatchObject({ kind: 'idle', statusLabel: 'idle' })
  })
})

describe('sessionPhase', () => {
  it('reads an idle, detached session with no lifecycle as starting, not ended', () => {
    expect(sessionPhase({ status: 'idle', ptyAttached: false })).toBe('starting')
  })

  it('does not treat completedAt alone as ended (holds stamp it too)', () => {
    expect(
      sessionPhase({ status: 'idle', ptyAttached: false, completedAt: '2026-08-01T00:00:00Z' }),
    ).toBe('starting')
  })

  it('reads an idle, attached session as live', () => {
    expect(sessionPhase({ status: 'idle', ptyAttached: true })).toBe('live')
  })

  it('reads a running, detached session as live', () => {
    expect(sessionPhase({ status: 'running', ptyAttached: false })).toBe('live')
  })

  it('reads a running, attached session as live', () => {
    expect(sessionPhase({ status: 'running', ptyAttached: true })).toBe('live')
  })

  it('maps streamer lifecycle onto the coarse phase', () => {
    expect(sessionPhase({ status: 'running', ptyAttached: true, lifecycle: 'attached' })).toBe(
      'live',
    )
    expect(sessionPhase({ status: 'idle', ptyAttached: false, lifecycle: 'resumable' })).toBe(
      'resumable',
    )
    expect(sessionPhase({ status: 'idle', ptyAttached: false, lifecycle: 'completed' })).toBe(
      'ended',
    )
    expect(sessionPhase({ status: 'idle', ptyAttached: false, lifecycle: 'failed' })).toBe(
      'ended',
    )
  })

  it('gives lifecycle precedence over a stale ptyAttached: true', () => {
    expect(
      sessionPhase({ status: 'idle', ptyAttached: true, lifecycle: 'completed' }),
    ).toBe('ended')
  })
})

describe('sessionOpensAsHistory', () => {
  it('opens history for ended and resumable lifecycles', () => {
    expect(
      sessionOpensAsHistory({ status: 'idle', ptyAttached: false, lifecycle: 'completed' }),
    ).toBe(true)
    expect(
      sessionOpensAsHistory({ status: 'idle', ptyAttached: false, lifecycle: 'resumable' }),
    ).toBe(true)
    expect(
      sessionOpensAsHistory({ status: 'running', ptyAttached: true, lifecycle: 'attached' }),
    ).toBe(false)
  })

  it('falls back to idle+detached when lifecycle is absent', () => {
    expect(sessionOpensAsHistory({ status: 'idle', ptyAttached: false })).toBe(true)
    expect(sessionOpensAsHistory({ status: 'running', ptyAttached: false })).toBe(false)
  })
})

describe('historyConversationIdFor', () => {
  const ID = 'e0049db9-ac52-40b3-bf43-a44ef604db00'
  const BOUND = '11111111-2222-4333-8444-555555555555'

  // The push for an external turn opened /session/<id>: lifecycle `detached`
  // reads as live, so the screen fell through to "Session ended".
  it('opens an external session as its conversation', () => {
    expect(
      historyConversationIdFor({
        id: ID,
        status: 'idle',
        ptyAttached: false,
        ownership: 'external',
        lifecycle: 'detached',
      }),
    ).toBe(ID)
  })

  it('prefers the bound conversation id', () => {
    expect(
      historyConversationIdFor({
        id: ID,
        boundConversationId: BOUND,
        status: 'idle',
        ptyAttached: false,
        ownership: 'external',
      }),
    ).toBe(BOUND)
  })

  it('opens an ended managed session with history as its conversation', () => {
    expect(
      historyConversationIdFor({
        id: ID,
        conversationId: ID,
        status: 'idle',
        ptyAttached: false,
        lifecycle: 'completed',
      }),
    ).toBe(ID)
  })

  it('keeps a live managed session on the session screen', () => {
    expect(
      historyConversationIdFor({
        id: ID,
        conversationId: ID,
        status: 'running',
        ptyAttached: true,
        ownership: 'managed',
        lifecycle: 'attached',
      }),
    ).toBeNull()
  })

  it('keeps an ended managed session with no conversation on the session screen', () => {
    expect(
      historyConversationIdFor({ id: ID, status: 'idle', ptyAttached: false, lifecycle: 'completed' }),
    ).toBeNull()
  })

  it('never opens a non-uuid id as a conversation', () => {
    expect(
      historyConversationIdFor({ id: 'disc_123', status: 'idle', ptyAttached: false, ownership: 'external' }),
    ).toBeNull()
  })
})

describe('deriveSessionPresentation subStatus', () => {
  it('passes the phase through for a managed live session', () => {
    expect(
      deriveSessionPresentation(base({ status: 'running', subStatus: 'working' })).subStatus,
    ).toBe('working')
  })

  // The gate is `presentation.live`, not raw `status`. An external session is
  // classified off ownership + processLiveness and never consults `status`, so a
  // raw-status gate would render a phase beside a badge reading "External".
  it('drops the phase for a session that is running but presents as external', () => {
    const presentation = deriveSessionPresentation(
      base({
        status: 'running',
        ownership: 'external',
        processLiveness: 'gone',
        subStatus: 'working',
      }),
    )
    expect(presentation.kind).toBe('stale')
    expect(presentation.subStatus).toBeNull()
  })

  it('drops the phase on an idle session', () => {
    expect(
      deriveSessionPresentation(base({ status: 'idle', subStatus: 'working' })).subStatus,
    ).toBeNull()
  })

  // A newer server may emit a phase this build does not know. Treat it as no
  // phase rather than rendering a raw wire value.
  it('treats an unrecognised phase as no phase', () => {
    expect(
      deriveSessionPresentation(
        base({ status: 'running', subStatus: 'compacting' as 'working' }),
      ).subStatus,
    ).toBeNull()
  })

  it('is null when the server omits the field entirely', () => {
    expect(deriveSessionPresentation(base({ status: 'running' })).subStatus).toBeNull()
  })
})

describe('failureTitleKind', () => {
  it('is failedToStart when the session never took a prompt', () => {
    expect(failureTitleKind(0)).toBe('failedToStart')
    expect(failureTitleKind(undefined)).toBe('failedToStart')
  })

  it('is endedWithError once the session took at least one prompt', () => {
    expect(failureTitleKind(5)).toBe('endedWithError')
  })
})

describe('deriveConversationPresentation', () => {
  it('returns unavailable when resume is blocked', () => {
    expect(
      deriveConversationPresentation({
        resumable: false,
        unavailableReason: 'path_missing',
      }),
    ).toMatchObject({
      kind: 'unavailable',
      statusLabel: 'unavailablePath',
      capabilities: { canResume: false },
    })
  })

  it('returns null when conversation is resumable', () => {
    expect(deriveConversationPresentation({ resumable: true })).toBeNull()
  })
})

describe('hasOpenPrompt', () => {
  it('marks a gated running session as needs-you, waiting', () => {
    const p = deriveSessionPresentation(base({ status: 'running', hasOpenPrompt: true }))
    expect(p.tier).toBe('needsYou')
    expect(p.statusLabel).toBe('waiting')
    expect(p.colorToken).toBe('waiting')
  })

  it('keeps a running session working when hasOpenPrompt is false or absent', () => {
    expect(deriveSessionPresentation(base({ status: 'running', hasOpenPrompt: false })).tier).toBe(
      'working',
    )
    expect(deriveSessionPresentation(base({ status: 'running' })).tier).toBe('working')
  })

  it('leaves waiting_input as needs-you when the field is absent', () => {
    expect(deriveSessionPresentation(base({ status: 'waiting_input' })).tier).toBe('needsYou')
  })

  it('ignores hasOpenPrompt on a non-live session', () => {
    expect(
      deriveSessionPresentation(
        base({ status: 'idle', ptyAttached: false, lifecycle: 'failed', hasOpenPrompt: true }),
      ).tier,
    ).toBe('cantResume')
  })

  it('also gates a resumed live session', () => {
    const p = deriveSessionPresentation(
      base({ status: 'running', resumedFromConversationId: 'c1', hasOpenPrompt: true }),
    )
    expect(p.kind).toBe('resumed')
    expect(p.tier).toBe('needsYou')
    expect(p.statusLabel).toBe('waiting')
  })
})

describe('isWorkingTurn', () => {
  it('is true for a running session the badge calls working', () => {
    expect(isWorkingTurn(base({ status: 'running' }))).toBe(true)
    expect(isWorkingTurn(base({ status: 'running', hasOpenPrompt: false }))).toBe(true)
  })

  it('is false when a gate holds status at running and the badge says needs you', () => {
    expect(isWorkingTurn(base({ status: 'running', hasOpenPrompt: true }))).toBe(false)
    expect(
      isWorkingTurn(
        base({ status: 'running', resumedFromConversationId: 'c1', hasOpenPrompt: true }),
      ),
    ).toBe(false)
  })

  it('is false while waiting for input, idle, or absent', () => {
    expect(isWorkingTurn(base({ status: 'waiting_input' }))).toBe(false)
    expect(isWorkingTurn(base({ status: 'idle' }))).toBe(false)
    expect(isWorkingTurn(null)).toBe(false)
    expect(isWorkingTurn(undefined)).toBe(false)
  })
})

describe('tier', () => {
  it('collapses every classification to one of five list words', () => {
    expect(deriveSessionPresentation(base({ status: 'waiting_input' })).tier).toBe('needsYou')
    expect(deriveSessionPresentation(base({ status: 'running' })).tier).toBe('working')
    expect(
      deriveSessionPresentation(base({ status: 'idle', lifecycle: 'starting' })).tier,
    ).toBe('working')
    expect(
      deriveSessionPresentation({ status: 'idle', ownership: 'external', processLiveness: 'alive' }).tier,
    ).toBe('external')
    expect(
      deriveSessionPresentation(base({ status: 'idle', lifecycle: 'failed' })).tier,
    ).toBe('cantResume')
    expect(
      deriveConversationPresentation({ resumable: false, unavailableReason: 'worktree_removed' })?.tier,
    ).toBe('cantResume')
  })

  it('reads a held session as resumable even while its wire status still says waiting', () => {
    expect(
      deriveSessionPresentation(
        base({ status: 'waiting_input', ptyAttached: false, lifecycle: 'resumable', interruptedStatus: 'waiting_input' }),
      ).tier,
    ).toBe('resumable')
    expect(deriveSessionPresentation(base({ status: 'on_hold' })).tier).toBe('resumable')
    expect(deriveSessionPresentation(base({ status: 'idle', ownership: 'historical' })).tier).toBe('resumable')
  })
})

describe('sessionMessageCount', () => {
  it('prefers the server total over the app-sent prompt count', () => {
    expect(sessionMessageCount({ messageCount: 12, promptCount: 2 })).toBe(12)
  })

  it('keeps a reported total of zero rather than falling back', () => {
    expect(sessionMessageCount({ messageCount: 0, promptCount: 2 })).toBe(0)
  })

  it('falls back to the prompt count when the server sends no total', () => {
    expect(sessionMessageCount({ promptCount: 2 })).toBe(2)
  })
})

describe('tierColorToken', () => {
  it('colors an external session as completed', () => {
    expect(tierColorToken('external')).toBe('completed')
  })
})

describe('externalTurnState', () => {
  const turn = (state: string): ExternalTurn => ({
    state: state as ExternalTurn['state'],
    updatedAt: '2026-01-01T00:00:00Z',
    source: 'claude-registry',
    confidence: 'inferred',
  })
  const external = (externalTurn?: ExternalTurn | null, processLiveness: 'alive' | 'gone' = 'alive') =>
    deriveSessionPresentation(
      base({ status: 'idle', ptyAttached: false, ownership: 'external', processLiveness, externalTurn }),
    )

  it.each([
    ['busy', turn('busy'), 'working'],
    ['shell', turn('shell'), 'working'],
    ['waiting', turn('waiting'), 'waiting'],
    ['idle', turn('idle'), 'idle'],
    ['unknown', turn('unknown'), null],
    ['a state this build does not know', turn('compacting'), null],
    ['null', null, null],
    ['missing', undefined, null],
  ])('reads %s', (_name, externalTurn, expected) => {
    const presentation = external(externalTurn)
    expect(presentation.externalTurnState).toBe(expected)
    expect(presentation).toMatchObject({
      tier: 'external',
      kind: 'external_live',
      capabilities: external(undefined).capabilities,
    })
  })

  it('is null for an External session that is not live', () => {
    expect(external(turn('busy'), 'gone').externalTurnState).toBeNull()
  })

  it('is null for a managed session', () => {
    expect(
      deriveSessionPresentation(base({ status: 'running', externalTurn: turn('busy') })).externalTurnState,
    ).toBeNull()
  })

  it('is null for a conversation row', () => {
    expect(
      deriveConversationPresentation({ resumable: false, unavailableReason: 'worktree_removed' })
        ?.externalTurnState,
    ).toBeNull()
  })
})
