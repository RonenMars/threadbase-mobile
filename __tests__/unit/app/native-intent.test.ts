import { redirectSystemPath } from '@/app/+native-intent'
import { rememberFocusedPath } from '@/lib/openLiveSurface'

const mockReplace = jest.fn()
const mockPush = jest.fn()

jest.mock('expo-router', () => ({
  router: {
    push: (...args: unknown[]) => mockPush(...args),
    replace: (...args: unknown[]) => mockReplace(...args),
    dismissTo: jest.fn(),
  },
}))

jest.mock('@/services/api-client', () => ({
  createApiForServer: () => ({
    get: jest.fn().mockResolvedValue({ id: 'b', status: 'running', ptyAttached: true }),
  }),
}))

describe('redirectSystemPath', () => {
  beforeEach(() => {
    mockReplace.mockClear()
    mockPush.mockClear()
    rememberFocusedPath('/')
  })

  it('returns the launch path unchanged on cold start', async () => {
    await expect(
      redirectSystemPath({ path: 'threadbase:///session/b?server=s1', initial: true }),
    ).resolves.toBe('threadbase:///session/b?server=s1')
    expect(mockReplace).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('replaces a showing session with a warm session URL and suppresses linking', async () => {
    rememberFocusedPath('/session/a')
    await expect(
      redirectSystemPath({ path: 'threadbase:///session/b?server=s1', initial: false }),
    ).resolves.toBeNull()
    expect(mockReplace).toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('leaves a pair or settings URL for Expo Router', async () => {
    await expect(
      redirectSystemPath({ path: 'threadbase://settings', initial: false }),
    ).resolves.toBe('threadbase://settings')
    expect(mockReplace).not.toHaveBeenCalled()
    expect(mockPush).not.toHaveBeenCalled()
  })
})
