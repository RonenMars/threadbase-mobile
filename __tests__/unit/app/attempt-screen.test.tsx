import React from 'react'
import { fireEvent, waitFor, render } from '@testing-library/react-native'
import AttemptScreen from '@/app/session/attempt'
import { createWrapper } from '@/test-utils'

const mockGetAttemptOutput = jest.fn()

jest.mock('expo-router', () => ({
  useRouter: () => ({ back: jest.fn(), canGoBack: () => true }),
  useFocusEffect: (cb: () => void | (() => void)) => {
    require('react').useEffect(() => cb(), [cb])
  },
  useLocalSearchParams: () => ({
    server: 'srv1', session: 'sess-ma', turn: 't1', step: 'dev', attempt: '2', label: 'Development',
  }),
}))
jest.mock('@/services/api-client', () => ({
  ...jest.requireActual('@/services/api-client'),
  getAttemptOutput: (...args: (string | number)[]) => mockGetAttemptOutput(...args),
}))

const output = (over: object = {}) => ({ turnId: 't1', step: 'dev', attempt: 2, output: 'made the header smaller', ...over })

describe('attempt screen', () => {
  beforeEach(() => mockGetAttemptOutput.mockReset())

  it('shows the output of the attempt it was opened for', async () => {
    mockGetAttemptOutput.mockResolvedValue(output())
    const view = await render(<AttemptScreen />, { wrapper: createWrapper() })
    await waitFor(() => expect(view.getByText('made the header smaller')).toBeTruthy())
    expect(view.getByText('Development · attempt 2')).toBeTruthy()
    expect(mockGetAttemptOutput).toHaveBeenCalledWith('srv1', 'sess-ma', 'dev', 2)
  })

  it.each([
    ['the read fails', () => mockGetAttemptOutput.mockRejectedValue(new Error('gone'))],
    ['the attempt left none', () => mockGetAttemptOutput.mockResolvedValue(output({ output: null }))],
    ['a newer run answers', () => mockGetAttemptOutput.mockResolvedValue(output({ turnId: 't2' }))],
  ])('says the output cannot be read when %s, and reads again on retry', async (_name, arrange) => {
    arrange()
    const view = await render(<AttemptScreen />, { wrapper: createWrapper() })
    await waitFor(() => expect(view.getByTestId('attempt-unreadable')).toBeTruthy())
    expect(view.queryByText('made the header smaller')).toBeNull()

    mockGetAttemptOutput.mockResolvedValue(output())
    await fireEvent.press(view.getByText('Retry'))
    await waitFor(() => expect(view.getByText('made the header smaller')).toBeTruthy())
  })
})
