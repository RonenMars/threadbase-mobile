import {
  ALL_TIERS,
  DEFAULT_FILTERS,
  applyListFilters,
  countByProvider,
  countByTier,
  displayedListItems,
  isDefaultFilters,
  isNeedsMePreset,
} from '@/lib/sessionFilters'
import type { MergedItem } from '@/components/sessions/now/mergedItems'
import type { MultiConversation, MultiSession } from '@/types/api'
import type { ProviderName } from '@/constants/providers'

const NOW = Date.parse('2026-09-13T12:00:00.000Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR

function session(overrides: Partial<MultiSession>, ms: number): MergedItem {
  return {
    kind: 'session',
    ms,
    item: {
      id: 's',
      serverId: 'srv',
      status: 'idle',
      ptyAttached: false,
      subStatus: null,
      projectPath: '/p',
      projectName: 'p',
      lastOutput: '',
      elapsedMs: 0,
      promptCount: 0,
      startedAt: new Date(ms).toISOString(),
      ...overrides,
    },
  }
}

function conversation(overrides: Partial<MultiConversation>, ms: number): MergedItem {
  return {
    kind: 'conversation',
    ms,
    item: { id: 'c', serverId: 'srv', title: 'c', projectPath: '/p', messageCount: 1, lastActivity: new Date(ms).toISOString(), ...overrides },
  }
}

const waiting = session({ id: 'w', status: 'waiting_input', ptyAttached: true, lifecycle: 'attached', provider: 'codex-cli' }, NOW - HOUR)
const running = session({ id: 'r', status: 'running', ptyAttached: true, lifecycle: 'attached' }, NOW - 2 * HOUR)
const held = session({ id: 'h', status: 'waiting_input', ptyAttached: false, lifecycle: 'resumable' }, NOW - 3 * DAY)
const failed = session({ id: 'f', status: 'idle', lifecycle: 'failed', provider: 'cursor' }, NOW - 10 * DAY)
const old = conversation({ id: 'old', provider: 'codex-cli' }, NOW - 40 * DAY)

const items = [waiting, running, held, failed, old]

describe('applyListFilters', () => {
  it('passes everything through at the defaults', () => {
    expect(applyListFilters(items, DEFAULT_FILTERS, NOW).map((i) => i.item.id)).toEqual(['w', 'r', 'h', 'f', 'old'])
  })

  it('keeps only the Needs-you tier for the needs-me preset', () => {
    const out = applyListFilters(items, { ...DEFAULT_FILTERS, tiers: ['needsYou'] }, NOW)
    expect(out.map((i) => i.item.id)).toEqual(['w'])
  })

  it('files a held session and every conversation under Resumable', () => {
    const out = applyListFilters(items, { ...DEFAULT_FILTERS, tiers: ['resumable'] }, NOW)
    expect(out.map((i) => i.item.id)).toEqual(['h', 'old'])
  })

  it('filters by agent, reading an unknown provider as Claude', () => {
    expect(applyListFilters(items, { ...DEFAULT_FILTERS, providers: ['claude-code'] }, NOW).map((i) => i.item.id)).toEqual(['r', 'h'])
    expect(applyListFilters(items, { ...DEFAULT_FILTERS, providers: ['codex-cli'] }, NOW).map((i) => i.item.id)).toEqual(['w', 'old'])
  })

  it('keeps a row whose provider this build has never heard of', () => {
    // The wire is untrusted: a newer streamer can send a provider name that is not in ProviderName.
    const newer = session({ id: 'n', provider: 'gemini-cli' as ProviderName }, NOW - HOUR)
    expect(applyListFilters([newer], DEFAULT_FILTERS, NOW).map((i) => i.item.id)).toEqual(['n'])
    expect(countByProvider([newer])).toEqual({
      'claude-code': 1,
      'codex-cli': 0,
      cursor: 0,
      copilot: 0,
      'grok-build': 0,
    })
  })

  it('counts and filters Copilot independently of Claude', () => {
    const copilot = session({id: 'cp', provider: 'copilot'}, NOW)
    const all = [...items, copilot]
    expect(countByProvider(all).copilot).toBe(1)
    expect(applyListFilters(all, {...DEFAULT_FILTERS, providers: ['copilot']}, NOW).map(i => i.item.id)).toEqual(['cp'])
  })

  it('counts and filters Grok Build independently of Cursor', () => {
    const grok = session({ id: 'gb', provider: 'grok-build' }, NOW)
    const cursor = session({ id: 'cu', provider: 'cursor' }, NOW)
    const all = [...items, grok, cursor]
    expect(countByProvider(all)['grok-build']).toBe(1)
    expect(countByProvider(all).cursor).toBe(2)
    expect(applyListFilters(all, { ...DEFAULT_FILTERS, providers: ['grok-build'] }, NOW).map((i) => i.item.id)).toEqual([
      'gb',
    ])
  })

  it('applies the recency window to every row', () => {
    expect(applyListFilters(items, { ...DEFAULT_FILTERS, activeWithin: 'today' }, NOW).map((i) => i.item.id)).toEqual(['w', 'r'])
    expect(applyListFilters(items, { ...DEFAULT_FILTERS, activeWithin: '7d' }, NOW).map((i) => i.item.id)).toEqual(['w', 'r', 'h'])
    expect(applyListFilters(items, { ...DEFAULT_FILTERS, activeWithin: '30d' }, NOW).map((i) => i.item.id)).toEqual(['w', 'r', 'h', 'f'])
  })

  it('returns nothing when every tier is off, never everything', () => {
    expect(applyListFilters(items, { ...DEFAULT_FILTERS, tiers: [] }, NOW)).toEqual([])
  })
})

describe('counts and presets', () => {
  it('counts live rows per tier on the unfiltered set', () => {
    expect(countByTier(items)).toEqual({ needsYou: 1, working: 1, resumable: 2, cantResume: 1, external: 0 })
  })

  it('counts rows per agent', () => {
    expect(countByProvider(items)).toEqual({
      'claude-code': 2,
      'codex-cli': 2,
      cursor: 1,
      copilot: 0,
      'grok-build': 0,
    })
  })

  it('counts badges from the filtered rows and drops a live session duplicate transcript', () => {
    const live = session(
      { id: 'live', conversationId: 'live', status: 'waiting_input', ptyAttached: true, lifecycle: 'attached', provider: 'codex-cli' },
      NOW - HOUR,
    )
    const duplicate = conversation({ id: 'live', provider: 'codex-cli' }, NOW - HOUR)
    const older = conversation({ id: 'older', provider: 'codex-cli' }, NOW - 2 * HOUR)
    const claude = session(
      { id: 'claude', provider: 'claude-code', status: 'idle', ptyAttached: false, lifecycle: 'resumable' },
      NOW - 2 * HOUR,
    )
    const displayed = displayedListItems(
      [live, duplicate, older, claude],
      { ...DEFAULT_FILTERS, providers: ['codex-cli'] },
      NOW,
    )

    expect(displayed.map((item) => item.item.id)).toEqual(['live', 'older'])
    expect(countByProvider(displayed)).toEqual({
      'claude-code': 0,
      'codex-cli': 2,
      cursor: 0,
      copilot: 0,
      'grok-build': 0,
    })
    expect(countByTier(displayed)).toEqual({ needsYou: 1, working: 0, resumable: 1, cantResume: 0, external: 0 })
  })

  it('recognises the defaults regardless of tier order', () => {
    expect(isDefaultFilters(DEFAULT_FILTERS)).toBe(true)
    expect(isDefaultFilters({ ...DEFAULT_FILTERS, tiers: [...ALL_TIERS].reverse() })).toBe(true)
    expect(isDefaultFilters({ ...DEFAULT_FILTERS, activeWithin: 'today' })).toBe(false)
  })

  it('recognises the needs-me preset only when nothing else is narrowed', () => {
    expect(isNeedsMePreset({ ...DEFAULT_FILTERS, tiers: ['needsYou'] })).toBe(true)
    expect(isNeedsMePreset({ ...DEFAULT_FILTERS, tiers: ['needsYou'], providers: ['codex-cli'] })).toBe(false)
  })
})
