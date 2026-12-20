import type { SessionRoute } from '@/lib/coldStartDeepLink'
import { openLiveSurface, openWarmLiveUrl } from '@/lib/openLiveSurface'

function fakeRouter() {
  return {
    push: jest.fn(),
    replace: jest.fn(),
  }
}

describe('openLiveSurface', () => {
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
})
