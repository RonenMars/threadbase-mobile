import React from 'react'
import { Alert, type AlertButton } from 'react-native'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import NewSessionScreen from '@/app/session/new'
import { ThemeProvider } from '@/contexts/ThemeContext'
import { NetworkError } from '@/services/api-client'

// /session/new owns the whole start-spawn lifecycle: fire the POST, show a
// countdown against the request budget, replace to the session on success,
// and offer Retry/Cancel on failure.

const mockBack = jest.fn()
const mockReplace = jest.fn()
const mockStartMutate = jest.fn()
const mockFocused = { current: true }
const mockParams: { current: Record<string, string> } = {
  current: { server: 'srv_alpha', path: 'work', projectName: 'work' },
}

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace, back: mockBack, navigate: jest.fn() }),
  useLocalSearchParams: () => mockParams.current,
  useGlobalSearchParams: () => ({}),
  useSegments: () => [],
  useIsFocused: () => mockFocused.current,
  useFocusEffect: (cb: () => void | (() => void)) => {
    require('react').useEffect(() => cb(), [cb])
  },
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  Stack: { Screen: () => null },
}))

jest.mock('@/hooks/useBrowse', () => ({
  START_SESSION_TIMEOUT_MS: 15_000,
  useStartSession: () => ({ mutate: mockStartMutate, isPending: false }),
}))

beforeEach(() => {
  mockBack.mockClear()
  mockReplace.mockClear()
  mockStartMutate.mockClear()
  mockFocused.current = true
  mockParams.current = { server: 'srv_alpha', path: 'work', projectName: 'work' }
})

async function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return await render(
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <NewSessionScreen />
      </QueryClientProvider>
    </ThemeProvider>,
  )
}

describe('/session/new start lifecycle', () => {
  it('fires the start request on mount', async () => {
    const { getByText, getByTestId } = await renderScreen()

    expect(mockStartMutate).toHaveBeenCalledTimes(1)
    expect(mockStartMutate.mock.calls[0][0]).toEqual({ path: 'work', projectName: 'work' })
    // Countdown starts at the full request budget, with the waking-up robot
    // (moved here from the session screen) and its rotating phrase.
    expect(getByText('15s')).toBeTruthy()
    expect(getByTestId('waking-up-animation')).toBeTruthy()
    expect(getByText("I'm waking up, I'll be ready in a moment…")).toBeTruthy()
  })

  it('replaces to the session on a ready result', async () => {
    await renderScreen()

    const { onSuccess } = mockStartMutate.mock.calls[0][1]
    await act(async () => onSuccess({ kind: 'ready', session: { id: 'sess_1', projectId: 'proj_1' } }))

    expect(mockReplace).toHaveBeenCalledTimes(1)
    expect(mockReplace).toHaveBeenCalledWith(expect.stringContaining('/session/sess_1'))
  })

  it('does not replace a covering session when start completes while blurred', async () => {
    const view = await renderScreen()
    mockFocused.current = false
    await view.rerender(
      <ThemeProvider>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}
        >
          <NewSessionScreen />
        </QueryClientProvider>
      </ThemeProvider>,
    )

    const { onSuccess } = mockStartMutate.mock.calls[0][1]
    await act(async () => onSuccess({ kind: 'ready', session: { id: 'sess_1', projectId: 'proj_1' } }))
    expect(mockReplace).not.toHaveBeenCalled()

    mockFocused.current = true
    await view.rerender(
      <ThemeProvider>
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })}
        >
          <NewSessionScreen />
        </QueryClientProvider>
      </ThemeProvider>,
    )
    expect(mockReplace).toHaveBeenCalledWith(expect.stringContaining('/session/sess_1'))
  })

  it('routes a pending result to the exact-id pending screen', async () => {
    await renderScreen()

    const { onSuccess } = mockStartMutate.mock.calls[0][1]
    await act(async () => onSuccess({ kind: 'pending', id: 'sess_9' }))

    const target = mockReplace.mock.calls[0][0] as string
    expect(target).toContain('/session/sess_9')
    expect(target).toContain('starting=1')
  })

  it('shows Retry/Cancel on failure; Retry re-fires, Cancel goes back', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    await renderScreen()

    const { onError } = mockStartMutate.mock.calls[0][1]
    await act(async () => onError(new NetworkError('boom', 'TIMEOUT')))

    expect(alertSpy).toHaveBeenCalledTimes(1)
    const buttons = (alertSpy.mock.calls[0][2] ?? []) as AlertButton[]

    // Retry: a fresh attempt re-fires the POST.
    await act(async () => buttons.find((b) => b.text === 'Retry')?.onPress?.())
    await waitFor(() => expect(mockStartMutate).toHaveBeenCalledTimes(2))

    // Cancel on the next failure: back to the hub, no further attempts.
    const { onError: onError2 } = mockStartMutate.mock.calls[1][1]
    await act(async () => onError2(new NetworkError('still down')))
    const buttons2 = (alertSpy.mock.calls[1][2] ?? []) as AlertButton[]
    await act(async () => buttons2.find((b) => b.text === 'Cancel')?.onPress?.())
    expect(mockBack).toHaveBeenCalledTimes(1)
    expect(mockStartMutate).toHaveBeenCalledTimes(2)

    alertSpy.mockRestore()
  })

  it('starts the picked flow, and a retry after a lost connection sends the same key', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    mockParams.current = {
      server: 'srv_alpha',
      path: '/work/site',
      projectName: 'site',
      flow: 'fix-website',
      conversationId: 'conv-1',
      idempotencyKey: 'key-1',
    }
    await renderScreen()

    const body = {
      path: '/work/site',
      projectName: 'site',
      flow: 'fix-website',
      conversationId: 'conv-1',
      idempotencyKey: 'key-1',
    }
    expect(mockStartMutate.mock.calls[0][0]).toEqual(body)

    await act(async () => mockStartMutate.mock.calls[0][1].onError(new NetworkError('boom')))
    const buttons = (alertSpy.mock.calls[0][2] ?? []) as AlertButton[]
    await act(async () => buttons.find((b) => b.text === 'Retry')?.onPress?.())
    await waitFor(() => expect(mockStartMutate).toHaveBeenCalledTimes(2))
    expect(mockStartMutate.mock.calls[1][0]).toEqual(body)

    alertSpy.mockRestore()
  })

  it('suppresses Retry when the provider CLI is not installed (#748)', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    await renderScreen()

    const { onError } = mockStartMutate.mock.calls[0][1]
    await act(async () => onError(new NetworkError('The claude command was not found on this server.', 'PROVIDER_NOT_INSTALLED')))

    const buttons = (alertSpy.mock.calls[0][2] ?? []) as AlertButton[]
    expect(buttons.some((b) => b.text === 'Retry')).toBe(false)
    expect(buttons.some((b) => b.text === 'Cancel')).toBe(true)

    alertSpy.mockRestore()
  })

  it('sends the extra directories from the `extra` param and names how many', async () => {
    mockParams.current = {
      server: 'srv_alpha',
      path: 'api',
      projectName: 'api',
      extra: JSON.stringify(['shared-lib', 'docs']),
    }
    const { getByText } = await renderScreen()

    expect(mockStartMutate.mock.calls[0][0]).toEqual({
      path: 'api',
      projectName: 'api',
      additionalPaths: ['shared-lib', 'docs'],
    })
    expect(getByText('+2 more folders')).toBeTruthy()
  })

  it('ignores a malformed `extra` param', async () => {
    mockParams.current = { server: 'srv_alpha', path: 'api', projectName: 'api', extra: '{oops' }
    const { queryByTestId } = await renderScreen()

    expect(mockStartMutate.mock.calls[0][0]).toEqual({ path: 'api', projectName: 'api' })
    expect(queryByTestId('start-more-directories')).toBeNull()
  })

  it.each(['INVALID_ADDITIONAL_PATHS', 'MULTI_DIRECTORY_UNSUPPORTED'])(
    'offers no Retry when the server refuses the directories (%s)',
    async (code) => {
      const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
      await renderScreen()

      const { onError } = mockStartMutate.mock.calls[0][1]
      await act(async () => onError(new NetworkError('Path not found: /w/gone', code)))

      const buttons = (alertSpy.mock.calls[0][2] ?? []) as AlertButton[]
      expect(alertSpy.mock.calls[0][1]).toBe('Path not found: /w/gone')
      expect(buttons.some((b) => b.text === 'Retry')).toBe(false)

      alertSpy.mockRestore()
    },
  )

  it('still offers Retry for an ordinary failure', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    await renderScreen()

    const { onError } = mockStartMutate.mock.calls[0][1]
    await act(async () => onError(new NetworkError('boom')))

    const buttons = (alertSpy.mock.calls[0][2] ?? []) as AlertButton[]
    expect(buttons.some((b) => b.text === 'Retry')).toBe(true)

    alertSpy.mockRestore()
  })

  it('still offers Retry on a TIMEOUT failure', async () => {
    const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {})
    await renderScreen()

    const { onError } = mockStartMutate.mock.calls[0][1]
    await act(async () => onError(new NetworkError('boom', 'TIMEOUT')))

    const buttons = (alertSpy.mock.calls[0][2] ?? []) as AlertButton[]
    expect(buttons.some((b) => b.text === 'Retry')).toBe(true)

    alertSpy.mockRestore()
  })

  it('cancel button under the countdown goes back to the hub', async () => {
    const { getByTestId } = await renderScreen()

    await fireEvent.press(getByTestId('start-cancel'))

    expect(mockBack).toHaveBeenCalledTimes(1)
  })
})
