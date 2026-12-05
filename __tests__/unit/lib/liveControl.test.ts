import {
  endsConnection,
  isAmbiguous,
  liveProblemFor,
  liveUnavailableFor,
  narrowLiveControlStatus,
  narrowLiveLease,
  narrowLiveScreen,
  newOperationId,
  serverSupportsLiveControl,
} from '@/lib/liveControl'

describe('serverSupportsLiveControl', () => {
  it('needs a server with input and leases, not just the phase 1 screen', () => {
    expect(serverSupportsLiveControl(null)).toBe(false)
    expect(serverSupportsLiveControl({ version: '1', machineName: 'm', platform: 'darwin', activeSessions: 0 })).toBe(false)
    expect(
      serverSupportsLiveControl({
        version: '1',
        machineName: 'm',
        platform: 'darwin',
        activeSessions: 0,
        externalControl: { runtime: 'tmux', screen: true, input: false },
      }),
    ).toBe(false)
    expect(
      serverSupportsLiveControl({
        version: '1',
        machineName: 'm',
        platform: 'darwin',
        activeSessions: 0,
        externalControl: { runtime: 'tmux', screen: true, input: true, leases: true },
      }),
    ).toBe(true)
  })
})

describe('narrowLiveControlStatus', () => {
  it('reads a granted, typeable status', () => {
    expect(
      narrowLiveControlStatus({
        available: true,
        capabilities: { screen: true, input: true },
        bindingId: 'ext_1',
        bindingRevision: 3,
        keys: ['enter', 'escape', 'f13'],
        lease: { state: 'held_by_other' },
      }),
    ).toEqual({
      available: true,
      canView: true,
      canType: true,
      bindingId: 'ext_1',
      bindingRevision: 3,
      paneInMode: false,
      keys: ['enter', 'escape'],
      lease: 'held_by_other',
    })
  })

  it('degrades a phase 1 or malformed status to view-only or nothing', () => {
    const phase1 = narrowLiveControlStatus({
      available: true,
      capabilities: { screen: true, input: false },
      bindingId: 'ext_1',
    })
    expect(phase1.canView).toBe(true)
    expect(phase1.canType).toBe(false)
    expect(phase1.keys).toEqual([])
    const none = narrowLiveControlStatus({ available: false, reason: 'NOT_IN_TMUX' })
    expect(none).toMatchObject({ available: false, canView: false, canType: false, reason: 'NOT_IN_TMUX' })
    expect(narrowLiveControlStatus(null).canView).toBe(false)
    expect(narrowLiveControlStatus({ available: true, bindingRevision: -2 }).bindingRevision).toBe(0)
    expect(narrowLiveControlStatus({ available: true, lease: { state: 'future' } }).lease).toBe('none')
  })
})

describe('narrowLiveScreen and narrowLiveLease', () => {
  it('accepts only what can be drawn and used', () => {
    expect(narrowLiveScreen({ bindingId: 'ext_1', screenRevision: 'sc_1', lines: ['a', 'b'] })).toMatchObject({
      lines: ['a', 'b'],
      truncated: false,
    })
    expect(narrowLiveScreen({ bindingId: 'ext_1', lines: ['a'] })).toBeNull()
    expect(narrowLiveLease({ bindingId: 'ext_1', leaseId: 'lease_1', renewAfterMs: 10_000, revision: 2 })).toEqual({
      bindingId: 'ext_1',
      leaseId: 'lease_1',
      renewAfterMs: 10_000,
      revision: 2,
    })
    expect(narrowLiveLease({ bindingId: 'ext_1', leaseId: 'lease_1', renewAfterMs: 5 })?.renewAfterMs).toBe(10_000)
    expect(narrowLiveLease({ bindingId: 'ext_1' })).toBeNull()
  })
})

describe('problems', () => {
  it('maps server codes to what the screen does about them', () => {
    expect(liveProblemFor('SCREEN_CHANGED')).toBe('screen_changed')
    expect(liveProblemFor('OUTCOME_UNKNOWN')).toBe('outcome_unknown')
    expect(isAmbiguous(liveProblemFor('TIMEOUT'))).toBe(true)
    expect(endsConnection(liveProblemFor('CONTROL_LEASE_HELD'))).toBe(true)
    expect(endsConnection(liveProblemFor('SCREEN_CHANGED'))).toBe(false)
    expect(endsConnection(liveProblemFor('OUTCOME_UNKNOWN'))).toBe(false)
    expect(liveProblemFor('SOMETHING_NEW')).toBe('failed')
    expect(liveUnavailableFor('INPUT_NOT_GRANTED')).toBe('needs_grant')
    expect(liveUnavailableFor('NOT_FOREGROUND')).toBe('not_in_tmux')
    expect(liveUnavailableFor(undefined)).toBe('other')
  })

  it('makes operation ids the server accepts, never repeating', () => {
    const a = newOperationId()
    const b = newOperationId()
    expect(a).toMatch(/^op_[a-z0-9_]{8,}$/)
    expect(a).not.toBe(b)
  })
})
