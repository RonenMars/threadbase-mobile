import {
  parseProvidersResponse,
  findProviderHealth,
  GENERIC_TERMINAL_CAPABILITIES,
  isProviderStartUnavailable,
} from '@/types/provider-health'

describe('parseProvidersResponse', () => {
  const valid = {
    providers: [
      {
        name: 'claude-code',
        available: true,
        version: '2.1.214',
        verifiedAgainst: { captured: ['2.1.214'], min: '2.1.0' },
        capabilities: {
          freshSessionId: 'explicit',
          resume: 'native',
          systemPrompt: 'flag',
          structuredQuestions: true,
          permissionGates: true,
          liveControl: true,
        },
        warnings: [],
      },
      {
        name: 'codex-cli',
        available: false,
        version: null,
        verifiedAgainst: { captured: ['0.140.0-alpha.19'], min: '0.140.0' },
        capabilities: {
          freshSessionId: 'late-bound',
          resume: 'native',
          systemPrompt: 'positional',
          structuredQuestions: false,
          permissionGates: true,
          liveControl: true,
        },
        warnings: [
          {
            code: 'provider_not_found',
            message: 'codex-cli could not be located.',
          },
        ],
      },
      {
        name: 'cursor',
        available: true,
        version: '2026.1.0',
        verifiedAgainst: { captured: ['2026.1.0'], min: '2026.1.0' },
        capabilities: {
          freshSessionId: 'late-bound',
          resume: 'native',
          systemPrompt: 'positional',
          structuredQuestions: false,
          permissionGates: false,
          liveControl: true,
        },
        warnings: [],
      },
    ],
  }

  it('parses the providers envelope', () => {
    const parsed = parseProvidersResponse(valid)
    expect(parsed?.providers).toHaveLength(3)
    expect(findProviderHealth(parsed?.providers, 'codex-cli')?.available).toBe(false)
    expect(findProviderHealth(parsed?.providers, 'cursor')?.available).toBe(true)
    expect(findProviderHealth(parsed?.providers, 'codex-cli')?.warnings[0].code).toBe(
      'provider_not_found',
    )
  })

  // Additive: an older streamer omits it, and that must still parse — a
  // required field would drop every provider such a server lists.
  it('keeps multiDirectory when sent and parses without it', () => {
    const withFlag = parseProvidersResponse({
      providers: [
        { ...valid.providers[0], capabilities: { ...valid.providers[0].capabilities, multiDirectory: true } },
        { ...valid.providers[2], capabilities: { ...valid.providers[2].capabilities, multiDirectory: false } },
      ],
    })
    expect(findProviderHealth(withFlag?.providers, 'claude-code')?.capabilities.multiDirectory).toBe(true)
    expect(findProviderHealth(withFlag?.providers, 'cursor')?.capabilities.multiDirectory).toBe(false)

    const withoutFlag = parseProvidersResponse(valid)
    expect(withoutFlag?.providers).toHaveLength(3)
    expect(findProviderHealth(withoutFlag?.providers, 'claude-code')?.capabilities).not.toHaveProperty(
      'multiDirectory',
    )

    const malformed = parseProvidersResponse({
      providers: [{ ...valid.providers[0], capabilities: { ...valid.providers[0].capabilities, multiDirectory: 'yes' } }],
    })
    expect(malformed?.providers[0].capabilities).not.toHaveProperty('multiDirectory')
  })

  it('retains Copilot capability and health data', () => {
    const parsed = parseProvidersResponse({providers: [{...valid.providers[0], name: 'copilot', capabilities: {
      freshSessionId: 'explicit', resume: 'native', systemPrompt: 'unsupported',
      structuredQuestions: false, permissionGates: false, liveControl: true,
    }}]})
    expect(findProviderHealth(parsed?.providers, 'copilot')?.capabilities.systemPrompt).toBe('unsupported')
  })

  it('retains Grok Build capability and health data', () => {
    const parsed = parseProvidersResponse({
      providers: [{
        ...valid.providers[0],
        name: 'grok-build',
        capabilities: {
          freshSessionId: 'explicit',
          resume: 'native',
          systemPrompt: 'flag',
          structuredQuestions: false,
          permissionGates: false,
          liveControl: true,
          multiDirectory: true,
        },
      }],
    })
    const grok = findProviderHealth(parsed?.providers, 'grok-build')
    expect(grok?.capabilities.systemPrompt).toBe('flag')
    expect(grok?.capabilities.multiDirectory).toBe(true)
    expect(grok?.capabilities.structuredQuestions).toBe(false)
    expect(grok?.capabilities.permissionGates).toBe(false)
  })

  it('rejects unknown provider names' , () => {
    const parsed = parseProvidersResponse({
      providers: [{ ...valid.providers[0], name: 'mystery-cli' }],
    })
    expect(parsed?.providers).toHaveLength(0)
  })

  it('exports generic-terminal fallback capabilities', () => {
    expect(GENERIC_TERMINAL_CAPABILITIES.structuredQuestions).toBe(false)
    expect(GENERIC_TERMINAL_CAPABILITIES.resume).toBe('unsupported')
  })
})

describe('isProviderStartUnavailable', () => {
  const listed = (available: boolean) => ({
    name: 'grok-build' as const,
    available,
    version: null,
    verifiedAgainst: { captured: [] },
    capabilities: GENERIC_TERMINAL_CAPABILITIES,
    warnings: [],
  })

  it('fails closed for Grok Build and Copilot when health is missing', () => {
    expect(isProviderStartUnavailable('grok-build', undefined)).toBe(true)
    expect(isProviderStartUnavailable('copilot', undefined)).toBe(true)
    expect(isProviderStartUnavailable('cursor', undefined)).toBe(false)
    expect(isProviderStartUnavailable('claude-code', undefined)).toBe(false)
  })

  it('follows available for every listed provider', () => {
    expect(isProviderStartUnavailable('grok-build', listed(true))).toBe(false)
    expect(isProviderStartUnavailable('grok-build', listed(false))).toBe(true)
    expect(isProviderStartUnavailable('cursor', { ...listed(false), name: 'cursor' })).toBe(true)
  })
})
