import React from 'react'
import { fireEvent, render, waitFor, within } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import BrowseScreen from '@/app/browse'
import { ThemeProvider } from '@/contexts/ThemeContext'
import { useServersStore } from '@/stores/servers'
import { useSettingsStore } from '@/stores/settings'
import type { Session } from '@/types/api'

// Browse no longer fires the start POST itself — it hands the parameters to
// /session/new via the route, and that screen owns the mutation. The provider
// travels as a query param (only when Codex is selected, matching the old
// payload shape).

const mockBack = jest.fn()
const mockPush = jest.fn()

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: mockBack, navigate: jest.fn() }),
  useLocalSearchParams: () => ({ server: 'srv_alpha' }),
  useGlobalSearchParams: () => ({}),
  useNavigation: () => ({ setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()) }),
  useSegments: () => [],
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  Redirect: () => null,
  Link: ({ children }: { children: React.ReactNode }) => children,
  Stack: { Screen: () => null },
  Tabs: { Screen: () => null },
}))

jest.mock('react-native-gesture-handler', () => {
  const ReactLib = require('react')
  const { View } = require('react-native')
  const noop: any = {
    activeOffsetX: () => noop,
    failOffsetY: () => noop,
    hitSlop: () => noop,
    onEnd: () => noop,
  }
  return {
    Gesture: { Pan: () => noop },
    GestureDetector: ({ children }: { children: React.ReactNode }) =>
      ReactLib.createElement(View, {}, children),
  }
})

jest.mock('react-native-reanimated', () => ({
  runOnJS: (fn: unknown) => fn,
}))

jest.mock('@/hooks/useBrowse', () => ({
  useBrowse: () => ({
    data: { directories: [] },
    isLoading: false,
    isError: false,
    error: null,
  }),
  useCreateDirectory: () => ({ mutate: jest.fn(), isPending: false }),
}))

let mockSessions: Session[] = []
jest.mock('@/hooks/useSession', () => ({
  useSessions: () => ({ data: mockSessions, refetch: jest.fn(), isPending: false }),
}))

const mockGetFlows = jest.fn()
const mockGet = jest.fn()
jest.mock('@/services/api-client', () => ({
  ...jest.requireActual('@/services/api-client'),
  getFlows: (...args: string[]) => mockGetFlows(...args),
  createApiForServer: () => ({ get: mockGet }),
}))

// Settled and empty by default. Left unmocked, this hook fetched for real,
// failed, and the tests below happened to run against an errored query — which
// stopped being harmless once a loading health check skeletons the selector
// these tests press. Each test that cares sets its own state.
let mockHealth: {
  data?: { providers: unknown[] }
  isLoading: boolean
} = { data: { providers: [] }, isLoading: false }

jest.mock('@/hooks/useProviderHealth', () => ({
  useProviderHealth: () => mockHealth,
}))

beforeEach(() => {
  mockBack.mockClear()
  mockPush.mockClear()
  mockHealth = { data: { providers: [] }, isLoading: false }
  mockSessions = []
  mockGetFlows.mockReset()
  mockGet.mockReset().mockResolvedValue([])
  useSettingsStore.setState({ showProviderVersionWarning: false, multiAgentSessions: false })
  seedFlows(undefined)
})

function seedFlows(flows: boolean | undefined) {
  useServersStore.setState({
    servers: { srv_alpha: { id: 'srv_alpha', url: 'http://stub', serverInfo: { flows } } },
  } as never)
}

const health = (name: string, available: boolean) => ({
  name,
  available,
  version: null,
  verifiedAgainst: { captured: [], min: null },
  capabilities: {},
  warnings: [],
})

async function renderScreen() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return await render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <BrowseScreen />
      </QueryClientProvider>
    </ThemeProvider>,
  )
}

describe('BrowseScreen e2e provider flow', () => {
  it('starts Claude by default without an explicit provider', async () => {
    const { getByText } = await renderScreen()

    await fireEvent.press(getByText('Start Session Here'))

    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
    const target = mockPush.mock.calls[0][0] as string
    expect(target).toContain('/session/new?')
    expect(target).not.toContain('provider=')
  })

  it('sends codex-cli when Codex is selected', async () => {
    const { getByTestId, getByText } = await renderScreen()

    await fireEvent.press(getByTestId('start-provider-codex-cli'))
    await fireEvent.press(getByText('Start Session Here'))

    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
    const target = mockPush.mock.calls[0][0] as string
    expect(target).toContain('/session/new?')
    expect(target).toContain('provider=codex-cli')
  })

  it('sends cursor when Cursor is selected', async () => {
    const { getByTestId, getByText } = await renderScreen()

    await fireEvent.press(getByTestId('start-provider-cursor'))
    await fireEvent.press(getByText('Start Session Here'))

    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
    const target = mockPush.mock.calls[0][0] as string
    expect(target).toContain('/session/new?')
    expect(target).toContain('provider=cursor')
  })

  it('sends copilot when the server advertises an installed Copilot', async () => {
    mockHealth = { data: {providers: [health('copilot', true)]}, isLoading: false }
    const {getByTestId, getByText} = await renderScreen()
    await fireEvent.press(getByTestId('start-provider-copilot'))
    await fireEvent.press(getByText('Start Session Here'))
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
    expect(mockPush.mock.calls[0][0]).toContain('provider=copilot')
  })

  it.each([undefined, false])('disables Copilot when availability is %s', async (available) => {
    mockHealth = { data: {providers: available === undefined ? [] : [health('copilot', available)]}, isLoading: false }
    const {getByTestId, getByText} = await renderScreen()
    expect(getByTestId('start-provider-copilot').props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(getByTestId('start-provider-copilot'))
    await fireEvent.press(getByText('Start Session Here'))
    expect(mockPush.mock.calls.every(([route]) => !route.includes('provider=copilot'))).toBe(true)
  })

  it('sends grok-build when the server advertises an installed Grok Build', async () => {
    mockHealth = { data: { providers: [health('grok-build', true)] }, isLoading: false }
    const { getByTestId, getByText } = await renderScreen()
    await fireEvent.press(getByTestId('start-provider-grok-build'))
    await fireEvent.press(getByText('Start Session Here'))
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
    expect(mockPush.mock.calls[0][0]).toContain('provider=grok-build')
    expect(mockPush.mock.calls[0][0]).not.toContain('provider=cursor')
  })

  it.each([undefined, false])('disables Grok Build when availability is %s', async (available) => {
    mockHealth = {
      data: { providers: available === undefined ? [] : [health('grok-build', available)] },
      isLoading: false,
    }
    const { getByTestId, getByText } = await renderScreen()
    expect(getByTestId('start-provider-grok-build').props.accessibilityState.disabled).toBe(true)
    await fireEvent.press(getByTestId('start-provider-grok-build'))
    await fireEvent.press(getByText('Start Session Here'))
    expect(mockPush.mock.calls.every(([route]) => !String(route).includes('provider=grok-build'))).toBe(true)
  })

  // `available === false` cannot express "we do not know yet": an undefined
  // health reads as not-unavailable, so the buttons painted enabled and then
  // greyed out once the answer arrived. They sit outside the directory list's
  // loading branch, so they paint before either request resolves.
  describe('while the health answer is still in flight', () => {
    beforeEach(() => {
      mockHealth = { data: undefined, isLoading: true }
    })

    it('skeletons the selector instead of claiming both providers work', async () => {
      const { getByTestId, queryByTestId } = await renderScreen()

      expect(getByTestId('start-provider-skeleton-claude-code')).toBeTruthy()
      expect(getByTestId('start-provider-skeleton-codex-cli')).toBeTruthy()
      expect(getByTestId('start-provider-skeleton-cursor')).toBeTruthy()
      expect(getByTestId('start-provider-skeleton-grok-build')).toBeTruthy()
      expect(queryByTestId('start-provider-claude-code')).toBeNull()
      expect(queryByTestId('start-provider-codex-cli')).toBeNull()
      expect(queryByTestId('start-provider-cursor')).toBeNull()
      expect(queryByTestId('start-provider-grok-build')).toBeNull()
    })
  })

  describe('once the health answer arrives', () => {
    it('leaves an available provider selectable', async () => {
      mockHealth = { data: { providers: [health('codex-cli', true)] }, isLoading: false }
      const { getByTestId } = await renderScreen()

      expect(getByTestId('start-provider-codex-cli').props.accessibilityState.disabled).toBe(false)
    })

    it('marks an unavailable provider disabled', async () => {
      mockHealth = { data: { providers: [health('codex-cli', false)] }, isLoading: false }
      const { getByTestId } = await renderScreen()

      expect(getByTestId('start-provider-codex-cli').props.accessibilityState.disabled).toBe(true)
    })
  })

  // An older streamer has no /api/providers, so the query settles with no data.
  // That must fail open — skeletoning forever, or greying every provider,
  // would make the screen unusable against a server that works fine.
  it('shows normal, selectable buttons when health never answers', async () => {
    mockHealth = { data: undefined, isLoading: false }
    const { getByTestId, queryByTestId } = await renderScreen()

    expect(queryByTestId('start-provider-skeleton-codex-cli')).toBeNull()
    expect(queryByTestId('start-provider-skeleton-cursor')).toBeNull()
    expect(getByTestId('start-provider-codex-cli').props.accessibilityState.disabled).toBe(false)
    expect(getByTestId('start-provider-grok-build').props.accessibilityState.disabled).toBe(true)
  })

  // The "you'll answer in the RAW terminal" note moved to the session screen's
  // status pill; Browse must not render it for any capability combination.
  it('does not show the raw-terminal note on Browse', async () => {
    mockHealth = {
      data: {
        providers: [
          {
            name: 'codex-cli',
            available: true,
            version: '1.0.0',
            verifiedAgainst: { captured: [] },
            capabilities: {
              freshSessionId: 'late-bound',
              resume: 'unsupported',
              systemPrompt: 'unsupported',
              structuredQuestions: false,
              permissionGates: false,
              liveControl: true,
            },
            warnings: [],
          },
        ],
      },
      isLoading: false,
    }
    const { queryByText, getByTestId } = await renderScreen()
    await fireEvent.press(getByTestId('start-provider-codex-cli'))

    expect(queryByText(/RAW terminal/)).toBeNull()
  })

  describe('the version_unverified warning', () => {
    const unverifiedText =
      'Installed provider version is unverified against this streamer — it may behave differently.'
    const notFoundText = 'Provider CLI not found on the server PATH.'

    const healthWith = (warnings: { code: string; message: string }[]) => ({
      name: 'claude-code',
      available: true,
      version: '1.0.0',
      verifiedAgainst: { captured: [], min: null },
      capabilities: {
        freshSessionId: 'explicit',
        resume: 'native',
        systemPrompt: 'flag',
        structuredQuestions: true,
        permissionGates: true,
        liveControl: true,
      },
      warnings,
    })

    it('is hidden by default', async () => {
      mockHealth = {
        data: { providers: [healthWith([{ code: 'version_unverified', message: 'x' }])] },
        isLoading: false,
      }
      const { queryByText, queryByTestId } = await renderScreen()

      expect(queryByText(unverifiedText)).toBeNull()
      expect(queryByTestId('browse-provider-warning')).toBeNull()
    })

    it('shows when the settings toggle is on', async () => {
      useSettingsStore.setState({ showProviderVersionWarning: true })
      mockHealth = {
        data: { providers: [healthWith([{ code: 'version_unverified', message: 'x' }])] },
        isLoading: false,
      }
      const { getByText } = await renderScreen()

      expect(getByText(unverifiedText)).toBeTruthy()
    })

    it('stays hidden in production even when the settings toggle is on', async () => {
      const globalWithDev = global as typeof global & { __DEV__: boolean }
      const prevDev = globalWithDev.__DEV__
      globalWithDev.__DEV__ = false
      useSettingsStore.setState({ showProviderVersionWarning: true })
      mockHealth = {
        data: { providers: [healthWith([{ code: 'version_unverified', message: 'x' }])] },
        isLoading: false,
      }
      try {
        const { queryByText, queryByTestId } = await renderScreen()
        expect(queryByText(unverifiedText)).toBeNull()
        expect(queryByTestId('browse-provider-warning')).toBeNull()
      } finally {
        globalWithDev.__DEV__ = prevDev
      }
    })

    it('still shows other warning codes when the toggle is off', async () => {
      mockHealth = {
        data: {
          providers: [healthWith([{ code: 'provider_not_found', message: 'x' }])],
        },
        isLoading: false,
      }
      const { getByText, queryByText } = await renderScreen()

      expect(getByText(notFoundText)).toBeTruthy()
      expect(queryByText(unverifiedText)).toBeNull()
    })
  })
})

describe('BrowseScreen flow picker', () => {
  const site = {
    id: 's1',
    serverId: 'srv_alpha',
    status: 'idle',
    projectPath: '/work/site',
    projectName: 'site',
    startedAt: '2026-12-19T00:00:00Z',
  } as Session & { serverId: string }
  const query = () => new URLSearchParams((mockPush.mock.calls[0][0] as string).split('?')[1])

  beforeEach(() => {
    useSettingsStore.setState({ multiAgentSessions: true })
    seedFlows(true)
    mockGetFlows.mockResolvedValue([
      { name: 'default', steps: [{ id: 'work' }] },
      { name: 'fix-website', steps: [{ id: 'spec' }, { id: 'fix' }] },
    ])
  })

  it('asks for the flow after the project, then starts it with a retry key', async () => {
    const view = await renderScreen()
    await fireEvent.press(view.getByText('Start Session Here'))
    expect(mockPush).not.toHaveBeenCalled()

    await fireEvent.press(await waitFor(() => view.getByTestId('flow-option-fix-website')))
    await fireEvent.press(view.getByTestId('flow-start'))
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
    expect(query().get('flow')).toBe('fix-website')
    expect(query().get('idempotencyKey')).toMatch(/^[0-9a-f-]{36}$/)
  })

  it.each([
    ['the server reports no flow support', () => seedFlows(undefined)],
    ['the setting is off', () => useSettingsStore.setState({ multiAgentSessions: false })],
  ])('starts a terminal session when %s', async (_name, arrange) => {
    arrange()
    const view = await renderScreen()
    await fireEvent.press(view.getByText('Start Session Here'))
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
    expect(query().has('flow')).toBe(false)
    expect(query().has('idempotencyKey')).toBe(false)
    expect(mockGetFlows).not.toHaveBeenCalled()
  })

  it('offers default alone while no worker has listed its flows', async () => {
    seedFlows(false)
    mockGetFlows.mockRejectedValue(new Error('503'))
    const view = await renderScreen()
    await fireEvent.press(view.getByText('Start Session Here'))
    await waitFor(() => view.getByTestId('flow-only-default'))
    await fireEvent.press(view.getByTestId('flow-start'))
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
    expect(query().get('flow')).toBe('default')
  })

  it('shows the picker on a tap on a Recent folder', async () => {
    mockSessions = [site]
    const view = await renderScreen()
    await fireEvent.press(await waitFor(() => view.getByTestId('recent-dir-preview-/work/site')))
    await waitFor(() => view.getByTestId('flow-option-fix-website'))
    await fireEvent.press(view.getByTestId('flow-start'))
    await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(1))
    expect(query().get('path')).toBe('/work/site')
    expect(query().get('flow')).toBe('default')
  })

  it('"Resume" on a Recent folder lists its unfinished sessions and opens one', async () => {
    mockSessions = [site]
    mockGet.mockResolvedValue([{ ...site, sessionName: 'Smaller header', ending: 'stopped' }])
    const view = await renderScreen()
    await fireEvent.press(await waitFor(() => view.getByTestId('resume-dir-/work/site')))
    await fireEvent.press(await waitFor(() => view.getByTestId('unfinished-session-s1')))
    await waitFor(() => expect(mockPush).toHaveBeenCalledWith('/session/s1?server=srv_alpha'))
    expect(mockBack).toHaveBeenCalledTimes(1)
  })

  it('offers the picker and "Resume" from the full list of Recent folders too', async () => {
    mockSessions = Array.from({ length: 8 }, (_, i) => ({
      ...site, id: `s${i}`, projectPath: `/work/p${i}`, projectName: `p${i}`,
    }))
    const view = await renderScreen()
    await fireEvent.press(view.getByTestId('recent-dirs-display-all'))
    const modal = within(view.getByTestId('recent-dirs-modal'))
    await fireEvent.press(modal.getByTestId('resume-dir-/work/p7'))
    await waitFor(() => view.getByTestId('unfinished-empty'))
    await fireEvent.press(view.getByTestId('flow-sheet-close'))
    await fireEvent.press(modal.getByTestId('recent-dir-row-/work/p7'))
    await waitFor(() => view.getByTestId('flow-option-default'))
    // iOS presents one modal at a time: the recents list stays up underneath.
    view.getByTestId('recent-dirs-modal')
  })

  it('has no "Resume" on a Recent folder without flow support', async () => {
    seedFlows(undefined)
    mockSessions = [site]
    const view = await renderScreen()
    await waitFor(() => view.getByTestId('recent-dir-preview-/work/site'))
    expect(view.queryByTestId('resume-dir-/work/site')).toBeNull()
  })
})
