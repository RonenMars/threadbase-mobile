import React from 'react'
import { act, fireEvent, waitFor } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { FlowDefinition } from '@threadbase-sh/agent-types'
import { FlowPicker, UnfinishedSessions } from '@/components/browse/FlowPicker'
import { ThemeProvider } from '@/contexts/ThemeContext'
import { renderWithI18n } from '@/test-utils/render'
import i18n from '@/test-utils/i18n-setup'
import type { Session } from '@/types/api'

const mockGetFlows = jest.fn()
const mockGet = jest.fn()
jest.mock('@/services/api-client', () => ({
  ...jest.requireActual('@/services/api-client'),
  getFlows: (...args: string[]) => mockGetFlows(...args),
  createApiForServer: () => ({ get: mockGet }),
}))

const FLOWS: FlowDefinition[] = [
  { name: 'build-feature', description: 'Spec, build and review', steps: [{ id: 'spec' }, { id: 'dev' }] },
  { name: 'default', steps: [{ id: 'work' }] },
  { name: 'fix-website', description: 'תיקון אתר קיים', steps: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] },
]

function withProviders(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } })
  return renderWithI18n(
    <QueryClientProvider client={client}>
      <ThemeProvider>{ui}</ThemeProvider>
    </QueryClientProvider>,
  )
}

const renderPicker = (props: Partial<React.ComponentProps<typeof FlowPicker>> = {}) =>
  withProviders(<FlowPicker serverId="srv" onClose={jest.fn()} onStart={jest.fn()} {...props} />)

beforeEach(() => {
  mockGetFlows.mockReset().mockResolvedValue(FLOWS)
  mockGet.mockReset()
})

describe('FlowPicker', () => {
  it('shows each flow with its description and step count, default selected', async () => {
    const onStart = jest.fn()
    const view = await renderPicker({ onStart })

    await waitFor(() => view.getByTestId('flow-option-build-feature'))
    view.getByText('build-feature')
    view.getByText('Spec, build and review')
    view.getByText('2 steps')
    view.getByText('1 step')
    expect(view.getByTestId('flow-option-default').props.accessibilityState.selected).toBe(true)
    expect(view.getByTestId('flow-option-build-feature').props.accessibilityState.selected).toBe(false)

    await fireEvent.press(view.getByTestId('flow-start'))
    expect(onStart).toHaveBeenCalledWith('default', expect.stringMatching(/^[0-9a-f-]{36}$/))
  })

  it('starts the flow the person picked', async () => {
    const onStart = jest.fn()
    const view = await renderPicker({ onStart })
    await fireEvent.press(await waitFor(() => view.getByTestId('flow-option-build-feature')))
    await fireEvent.press(view.getByTestId('flow-start'))
    expect(onStart.mock.calls[0][0]).toBe('build-feature')
  })

  it('preselects the flow a conversation last ran', async () => {
    const view = await renderPicker({ initialFlow: 'fix-website' })
    await waitFor(() => view.getByTestId('flow-option-fix-website'))
    expect(view.getByTestId('flow-option-fix-website').props.accessibilityState.selected).toBe(true)
  })

  it('lets a pick win over the preselected flow, under the same retry key', async () => {
    const onStart = jest.fn()
    const view = await renderPicker({ initialFlow: 'fix-website', onStart })
    await waitFor(() => view.getByTestId('flow-option-build-feature'))
    await fireEvent.press(view.getByTestId('flow-start'))
    await fireEvent.press(view.getByTestId('flow-option-build-feature'))
    await fireEvent.press(view.getByTestId('flow-start'))
    expect(onStart.mock.calls.map(([flow]) => flow)).toEqual(['fix-website', 'build-feature'])
    expect(onStart.mock.calls[1][1]).toBe(onStart.mock.calls[0][1])
  })

  it('falls back to default when the flow a conversation ran is gone', async () => {
    const onStart = jest.fn()
    const view = await renderPicker({ initialFlow: 'removed-flow', onStart })
    await waitFor(() => view.getByTestId('flow-option-default'))
    await fireEvent.press(view.getByTestId('flow-start'))
    expect(onStart.mock.calls[0][0]).toBe('default')
  })

  it.each([
    ['fails to load', () => mockGetFlows.mockRejectedValue(new Error('503'))],
    ['is empty', () => mockGetFlows.mockResolvedValue([])],
  ])('says so and offers default alone when the list %s', async (_name, arrange) => {
    arrange()
    const onStart = jest.fn()
    const view = await renderPicker({ initialFlow: 'fix-website', onStart })
    await waitFor(() => view.getByTestId('flow-only-default'))
    expect(view.getAllByTestId(/^flow-option-/)).toHaveLength(1)
    await fireEvent.press(view.getByTestId('flow-start'))
    expect(onStart.mock.calls[0][0]).toBe('default')
  })

  it('cannot start before the list has answered', async () => {
    mockGetFlows.mockReturnValue(new Promise(() => {}))
    const onStart = jest.fn()
    const view = await renderPicker({ initialFlow: 'fix-website', onStart })
    view.getByTestId('flow-loading')
    await fireEvent.press(view.getByTestId('flow-start'))
    expect(onStart).not.toHaveBeenCalled()
  })

  it('gives two taps on start the same retry key', async () => {
    const onStart = jest.fn()
    const view = await renderPicker({ onStart })
    await waitFor(() => view.getByTestId('flow-option-default'))
    await fireEvent.press(view.getByTestId('flow-start'))
    await fireEvent.press(view.getByTestId('flow-start'))
    expect(onStart.mock.calls[1]).toEqual(onStart.mock.calls[0])
  })

  it('keeps Latin names left to right and Hebrew text right to left in an RTL app', async () => {
    await act(async () => { await i18n.changeLanguage('he') })
    try {
      const view = await renderPicker()
      await waitFor(() => view.getByText('build-feature'))
      expect(view.getByText('build-feature')).toHaveStyle({ writingDirection: 'ltr' })
      expect(view.getByText('תיקון אתר קיים')).toHaveStyle({ writingDirection: 'rtl' })
    } finally {
      await act(async () => { await i18n.changeLanguage('en') })
    }
  })
})

describe('UnfinishedSessions', () => {
  const session: Session = {
    id: 'sess-1',
    status: 'idle',
    subStatus: null,
    ptyAttached: false,
    projectPath: '/work/site',
    projectName: 'site',
    lastOutput: '',
    elapsedMs: 0,
    promptCount: 1,
    startedAt: '2026-12-19T00:00:00Z',
    sessionName: 'Make the header smaller',
    flow: { name: 'fix-website' },
    ending: 'stopped',
  }
  const renderList = (onOpen = jest.fn()) =>
    withProviders(
      <UnfinishedSessions serverId="srv" folder={{ path: '/work/site', name: 'site' }} onClose={jest.fn()} onOpen={onOpen} />,
    )

  it('shows a loading row, then the sessions, and opens the one picked', async () => {
    let answer: (sessions: Session[]) => void = () => {}
    mockGet.mockReturnValue(new Promise((resolve) => { answer = resolve }))
    const onOpen = jest.fn()
    const view = await renderList(onOpen)
    view.getByTestId('unfinished-loading')
    expect(mockGet.mock.calls[0][0]).toBe('/api/sessions?unfinishedIn=%2Fwork%2Fsite')

    await act(async () => answer([session]))
    await waitFor(() => view.getByText('Make the header smaller'))
    view.getByText('fix-website')
    view.getByText('Stopped')
    await fireEvent.press(view.getByTestId('unfinished-session-sess-1'))
    expect(onOpen).toHaveBeenCalledWith('sess-1')
  })

  it.each([
    [{ ending: 'failed' as const }, 'Failed'],
    [{ ending: undefined, status: 'running' as const }, 'Running'],
    [{ ending: undefined, status: 'waiting_input' as const }, 'Waiting for you'],
  ])('names the state of %o', async (state, label) => {
    mockGet.mockResolvedValue([{ ...session, ...state }])
    const view = await renderList()
    await waitFor(() => view.getByText(label))
  })

  it('says when the folder has none', async () => {
    mockGet.mockResolvedValue([])
    const view = await renderList()
    await waitFor(() => view.getByTestId('unfinished-empty'))
  })

  it('takes an answer that is no list as a failure', async () => {
    mockGet.mockResolvedValue({ error: 'unknown parameter' })
    const view = await renderList()
    await waitFor(() => view.getByTestId('unfinished-error'))
  })

  it('offers a retry when the list fails', async () => {
    mockGet.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce([session])
    const view = await renderList()
    await waitFor(() => view.getByTestId('unfinished-error'))
    expect(view.queryByTestId('unfinished-empty')).toBeNull()
    await fireEvent.press(view.getByText('Retry'))
    await waitFor(() => view.getByText('Make the header smaller'))
  })
})
