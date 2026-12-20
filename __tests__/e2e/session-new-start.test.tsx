import React from 'react'
import { act, fireEvent, render, waitFor } from '@testing-library/react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import NewSessionScreen from '@/app/session/new'
import { ThemeProvider } from '@/contexts/ThemeContext'
import { NetworkError } from '@/services/api-client'
import { answerDialog, currentDialog, mountRootDialogScope, openDialogs } from '@/test-utils/dialogs'

// /session/new owns the whole start-spawn lifecycle: fire the POST, show a
// countdown against the request budget, replace to the session on success,
// and offer Retry/Cancel on failure.

const mockBack = jest.fn()
const mockReplace = jest.fn()
const mockStartMutate = jest.fn()
const mockParams: { current: Record<string, string> } = {
  current: { server: 'srv_alpha', path: 'work', projectName: 'work' },
}

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: mockReplace, back: mockBack, navigate: jest.fn() }),
  useLocalSearchParams: () => mockParams.current,
  useGlobalSearchParams: () => ({}),
  useSegments: () => [],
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
  mockParams.current = { server: 'srv_alpha', path: 'work', projectName: 'work' }
})

function dialogLabels() {
  return currentDialog()?.actions.map((action) => action.label) ?? []
}

async function pressDialog(label: string) {
  const action = currentDialog()?.actions.find((a) => a.label === label)
  if (!action) throw new Error(`no "${label}" action`)
  await answerDialog(action.id)
}

mountRootDialogScope()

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

  it('routes a pending result to the exact-id pending screen', async () => {
    await renderScreen()

    const { onSuccess } = mockStartMutate.mock.calls[0][1]
    await act(async () => onSuccess({ kind: 'pending', id: 'sess_9' }))

    const target = mockReplace.mock.calls[0][0] as string
    expect(target).toContain('/session/sess_9')
    expect(target).toContain('starting=1')
  })

  it('shows Retry/Cancel on failure; Retry re-fires, Cancel goes back', async () => {
    await renderScreen()

    const { onError } = mockStartMutate.mock.calls[0][1]
    await act(async () => onError(new NetworkError('boom', 'TIMEOUT')))

    expect(openDialogs()).toHaveLength(1)

    // Retry: a fresh attempt re-fires the POST.
    await pressDialog('Retry')
    await waitFor(() => expect(mockStartMutate).toHaveBeenCalledTimes(2))

    // Cancel on the next failure: back to the hub, no further attempts.
    const { onError: onError2 } = mockStartMutate.mock.calls[1][1]
    await act(async () => onError2(new NetworkError('still down')))
    await pressDialog('Cancel')
    expect(mockBack).toHaveBeenCalledTimes(1)
    expect(mockStartMutate).toHaveBeenCalledTimes(2)
  })

  it('starts the picked flow, and a retry after a lost connection sends the same key', async () => {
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
    await pressDialog('Retry')
    await waitFor(() => expect(mockStartMutate).toHaveBeenCalledTimes(2))
    expect(mockStartMutate.mock.calls[1][0]).toEqual(body)
  })

  it('suppresses Retry when the provider CLI is not installed (#748)', async () => {
    await renderScreen()

    const { onError } = mockStartMutate.mock.calls[0][1]
    await act(async () => onError(new NetworkError('The claude command was not found on this server.', 'PROVIDER_NOT_INSTALLED')))

    const buttons = dialogLabels()
    expect(buttons.includes('Retry')).toBe(false)
    expect(buttons.includes('Cancel')).toBe(true)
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
      await renderScreen()

      const { onError } = mockStartMutate.mock.calls[0][1]
      await act(async () => onError(new NetworkError('Path not found: /w/gone', code)))

      const buttons = dialogLabels()
      expect(currentDialog()?.message).toBe('Path not found: /w/gone')
      expect(buttons.includes('Retry')).toBe(false)
    },
  )

  it('still offers Retry for an ordinary failure', async () => {
    await renderScreen()

    const { onError } = mockStartMutate.mock.calls[0][1]
    await act(async () => onError(new NetworkError('boom')))

    const buttons = dialogLabels()
    expect(buttons.includes('Retry')).toBe(true)
  })

  it('still offers Retry on a TIMEOUT failure', async () => {
    await renderScreen()

    const { onError } = mockStartMutate.mock.calls[0][1]
    await act(async () => onError(new NetworkError('boom', 'TIMEOUT')))

    const buttons = dialogLabels()
    expect(buttons.includes('Retry')).toBe(true)
  })

  it('treats Back on the failure dialog as Cancel', async () => {
    await renderScreen()
    await act(async () => mockStartMutate.mock.calls[0][1].onError(new NetworkError('boom')))
    await answerDialog(null)
    expect(mockBack).toHaveBeenCalledTimes(1)
    expect(mockStartMutate).toHaveBeenCalledTimes(1)
  })

  it('neither retries nor navigates once the screen is gone', async () => {
    const { unmount } = await renderScreen()
    await act(async () => mockStartMutate.mock.calls[0][1].onError(new NetworkError('boom')))
    await unmount()
    expect(openDialogs()).toHaveLength(0)
    expect(mockBack).not.toHaveBeenCalled()
    expect(mockStartMutate).toHaveBeenCalledTimes(1)
  })

  it('cancel button under the countdown goes back to the hub', async () => {
    const { getByTestId } = await renderScreen()

    await fireEvent.press(getByTestId('start-cancel'))

    expect(mockBack).toHaveBeenCalledTimes(1)
  })
})
