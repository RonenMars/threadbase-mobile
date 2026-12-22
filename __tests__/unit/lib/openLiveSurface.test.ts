import type { SessionRoute } from '@/lib/coldStartDeepLink'
import {
  currentFocusedPath,
  openLiveSurface,
  openWarmLiveUrl,
  rememberFocusedPath,
  rememberStackDepth,
} from '@/lib/openLiveSurface'
import {
  clearLiveSurfaceNavigation,
  peekLiveSurfaceNavigation,
} from '@/lib/liveSurfaceNavigation'

function fakeRouter() {
  return {
    push: jest.fn(),
    replace: jest.fn(),
    dismissTo: jest.fn(),
  }
}

describe('openLiveSurface', () => {
  afterEach(() => {
    rememberStackDepth(1)
    clearLiveSurfaceNavigation()
  })

  it('pushes a session when the homepage is focused', () => {
    const router = fakeRouter()
    openLiveSurface(router, '/', '/session/a?server=s1')
    expect(router.push).toHaveBeenCalledWith('/session/a?server=s1')
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('replaces a showing session with a different session', () => {
    const router = fakeRouter()
    openLiveSurface(router, '/session/a', '/session/b?server=s1')
    expect(router.replace).toHaveBeenCalledWith('/session/b?server=s1')
    expect(router.push).not.toHaveBeenCalled()
  })

  it('replaces a showing session with a conversation', () => {
    const router = fakeRouter()
    openLiveSurface(router, '/session/a', '/conversation/c?server=s1')
    expect(router.replace).toHaveBeenCalledWith('/conversation/c?server=s1')
    expect(router.push).not.toHaveBeenCalled()
  })

  it('replaces a showing conversation with a session', () => {
    const router = fakeRouter()
    openLiveSurface(router, '/conversation/c', '/session/b?server=s1')
    expect(router.replace).toHaveBeenCalledWith('/session/b?server=s1')
    expect(router.push).not.toHaveBeenCalled()
  })

  it('does not stack a second copy of the session already showing', () => {
    const router = fakeRouter()
    openLiveSurface(router, '/session/a', '/session/a?server=s1')
    expect(router.push).not.toHaveBeenCalled()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('pushes when the start-session screen is focused', () => {
    const router = fakeRouter()
    openLiveSurface(router, '/session/new', '/session/a?server=s1')
    expect(router.push).toHaveBeenCalledWith('/session/a?server=s1')
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('pushes when a pending start is focused', () => {
    const router = fakeRouter()
    openLiveSurface(router, '/session/pending_b?starting=1', '/session/c?server=s1')
    expect(router.push).toHaveBeenCalledWith('/session/c?server=s1')
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('pushes when a starting=1 session is focused before attach', () => {
    const router = fakeRouter()
    openLiveSurface(router, '/session/b?starting=1', '/session/c?server=s1')
    expect(router.push).toHaveBeenCalledWith('/session/c?server=s1')
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('dismisses a drill-in stack before opening the notification target', () => {
    const router = fakeRouter()
    rememberStackDepth(3)
    openLiveSurface(router, '/conversation/history', '/session/b?server=s1')
    expect(router.dismissTo).toHaveBeenCalledWith('/')
    expect(router.push).toHaveBeenCalledWith('/session/b?server=s1')
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('arms the leave-guard bypass before replacing a live session', () => {
    const router = fakeRouter()
    router.replace.mockImplementation(() => {
      expect(peekLiveSurfaceNavigation()).toEqual(expect.any(Function))
    })
    openLiveSurface(router, '/session/a', '/session/b?server=s1')
    expect(router.replace).toHaveBeenCalledWith('/session/b?server=s1')
    expect(peekLiveSurfaceNavigation()).toEqual(expect.any(Function))
  })

  it('does not clear the bypass when replace is not taken in the same turn', () => {
    const router = fakeRouter()
    openLiveSurface(router, '/session/a', '/session/b?server=s1')
    expect(peekLiveSurfaceNavigation()).toEqual(expect.any(Function))
  })
})

describe('openWarmLiveUrl', () => {
  const resolve = async (target: SessionRoute) => target

  it('replaces session A with a warm URL for session B', async () => {
    const router = fakeRouter()
    await expect(
      openWarmLiveUrl(router, '/session/a', 'threadbase://session/b?server=s1', resolve),
    ).resolves.toBe(true)
    expect(router.replace).toHaveBeenCalledWith('/session/b?server=s1')
    expect(router.push).not.toHaveBeenCalled()
  })

  it('does not stack a second copy of the session already showing', async () => {
    const router = fakeRouter()
    await expect(
      openWarmLiveUrl(router, '/session/a', 'threadbase://session/a?server=s1', resolve),
    ).resolves.toBe(true)
    expect(router.push).not.toHaveBeenCalled()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('pushes a warm URL while the homepage is focused', async () => {
    const router = fakeRouter()
    await expect(
      openWarmLiveUrl(router, '/', 'threadbase://session/b?server=s1', resolve),
    ).resolves.toBe(true)
    expect(router.push).toHaveBeenCalledWith('/session/b?server=s1')
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('leaves a non-session URL for Expo Router', async () => {
    const router = fakeRouter()
    await expect(openWarmLiveUrl(router, '/session/a', 'threadbase://settings', resolve)).resolves.toBe(
      false,
    )
    expect(router.push).not.toHaveBeenCalled()
    expect(router.replace).not.toHaveBeenCalled()
  })

  it('replaces session A with a three-slash warm URL for session B', async () => {
    const router = fakeRouter()
    await expect(
      openWarmLiveUrl(router, '/session/a', 'threadbase:///session/b?server=s1', resolve),
    ).resolves.toBe(true)
    expect(router.replace).toHaveBeenCalledWith('/session/b?server=s1')
    expect(router.push).not.toHaveBeenCalled()
  })

  it('replaces session A with a path-only warm URL for session B', async () => {
    const router = fakeRouter()
    await expect(openWarmLiveUrl(router, '/session/a', '/session/b?server=s1', resolve)).resolves.toBe(
      true,
    )
    expect(router.replace).toHaveBeenCalledWith('/session/b?server=s1')
    expect(router.push).not.toHaveBeenCalled()
  })

  it('replaces a showing session with a three-slash conversation URL', async () => {
    const router = fakeRouter()
    await expect(
      openWarmLiveUrl(router, '/session/a', 'threadbase:///conversation/c1', resolve),
    ).resolves.toBe(true)
    expect(router.replace).toHaveBeenCalledWith('/conversation/c1')
    expect(router.push).not.toHaveBeenCalled()
  })
})

describe('rememberFocusedPath', () => {
  afterEach(() => {
    rememberFocusedPath('/')
    rememberStackDepth(1)
    clearLiveSurfaceNavigation()
  })

  it('is what a warm open reads when the caller uses currentFocusedPath', async () => {
    const router = fakeRouter()
    rememberFocusedPath('/session/a')
    await expect(
      openWarmLiveUrl(
        router,
        currentFocusedPath(),
        'threadbase:///session/b?server=s1',
        async (target: SessionRoute) => target,
      ),
    ).resolves.toBe(true)
    expect(router.replace).toHaveBeenCalledWith('/session/b?server=s1')
    expect(router.push).not.toHaveBeenCalled()
  })
})
