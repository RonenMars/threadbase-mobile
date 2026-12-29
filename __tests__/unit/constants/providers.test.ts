import {
  CURSOR_PROVIDER,
  isProviderName,
  providerColor,
  providerLabelKey,
  PROVIDER_COLOR,
  PROVIDER_NAMES,
} from '@/constants/providers'

describe('provider helpers', () => {
  it('accepts cursor and the legacy cursor-cli alias', () => {
    expect(isProviderName(CURSOR_PROVIDER)).toBe(true)
    expect(isProviderName('cursor-cli')).toBe(true)
    expect(isProviderName('mystery-cli')).toBe(false)
  })

  it('maps cursor and cursor-cli to the cursor label key', () => {
    expect(providerLabelKey(CURSOR_PROVIDER)).toBe('cursor')
    expect(providerLabelKey('cursor-cli')).toBe('cursor')
    expect(providerLabelKey('codex-cli')).toBe('codex')
    expect(providerLabelKey(undefined)).toBe('claude')
  })

  it('resolves every provider through PROVIDER_COLOR', () => {
    expect(providerColor('claude-code')).toBe(PROVIDER_COLOR.claude)
    expect(providerColor('codex-cli')).toBe(PROVIDER_COLOR.codex)
    expect(providerColor(CURSOR_PROVIDER)).toBe(PROVIDER_COLOR.cursor)
    expect(providerColor(undefined)).toBe(PROVIDER_COLOR.claude)
  })
})

describe('Muse identity', () => {
  it('preserves Muse rather than labelling it Claude', () => {
    expect(isProviderName('muse')).toBe(true)
    expect(providerLabelKey('muse')).toBe('muse')
    expect(PROVIDER_NAMES).toContain('muse')
  })

  it('gives Muse a colour no other provider uses', () => {
    const others = [PROVIDER_COLOR.claude, PROVIDER_COLOR.codex, PROVIDER_COLOR.cursor, PROVIDER_COLOR.copilot]
    expect(providerColor('muse')).toBe(PROVIDER_COLOR.muse)
    expect(others).not.toContain(PROVIDER_COLOR.muse)
  })
})

describe('Copilot identity', () => {
  it('preserves Copilot rather than labelling it Claude', () => {
    expect(isProviderName('copilot')).toBe(true)
    expect(providerLabelKey('copilot')).toBe('copilot')
    expect(providerColor('copilot')).not.toBe(providerColor('claude-code'))
  })
})
