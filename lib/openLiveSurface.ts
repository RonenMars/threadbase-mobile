import type { Href } from 'expo-router'
import {
  conversationPathFromUrl,
  sessionRouteFromUrl,
  type SessionRoute,
} from '@/lib/coldStartDeepLink'

type LiveSurfaceRouter = {
  push: (href: Href) => void
  replace: (href: Href) => void
}

/** `/session/<id>` or `/conversation/<id>`, excluding the start-session screen. */
export function liveSurfaceKey(path: string): string | null {
  const pathname = path.split('?')[0] ?? path
  if (pathname === '/session/new') return null
  const match = /^\/(session|conversation)\/([^/]+)$/.exec(pathname)
  if (!match) return null
  return `${match[1]}/${decodeURIComponent(match[2])}`
}

/**
 * Notification, cold-start, and warm-link opens. A live session or conversation
 * already on screen is replaced so Back does not walk earlier hops. Any other
 * focused route still pushes, matching homepage and list opens.
 */
export function openLiveSurface(
  router: LiveSurfaceRouter,
  focusedPath: string,
  resolvedPath: Href,
): void {
  const showing = liveSurfaceKey(focusedPath)
  const target = liveSurfaceKey(String(resolvedPath))
  if (showing && target && showing === target) return
  if (showing) {
    router.replace(resolvedPath)
    return
  }
  router.push(resolvedPath)
}

let focusedPath = '/'

/** AuthGate writes the visible path so a warm link can apply the same open rule. */
export function rememberFocusedPath(path: string): void {
  focusedPath = path
}

export function currentFocusedPath(): string {
  return focusedPath
}

function asThreadbaseUrl(url: string): string {
  if (url.startsWith('/session/') || url.startsWith('/conversation/')) return `threadbase:/${url}`
  return url
}

/**
 * A URL delivered while the app is running. Returns true when this helper
 * opened the live surface, so the caller can stop Expo Router from navigating
 * the same URL and stacking another screen.
 */
export async function openWarmLiveUrl(
  router: LiveSurfaceRouter,
  focused: string,
  url: string,
  resolve: (target: SessionRoute) => Promise<SessionRoute>,
): Promise<boolean> {
  const href = asThreadbaseUrl(url)
  const session = sessionRouteFromUrl(href)
  if (session) {
    const resolved = await resolve(session)
    openLiveSurface(router, focused, resolved.path)
    return true
  }
  const conversation = conversationPathFromUrl(href)
  if (conversation) {
    openLiveSurface(router, focused, conversation)
    return true
  }
  return false
}
