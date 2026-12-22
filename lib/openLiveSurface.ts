import type { Href } from 'expo-router'
import {
  conversationPathFromUrl,
  sessionRouteFromUrl,
  type SessionRoute,
} from '@/lib/coldStartDeepLink'
import { clientLog } from '@/lib/clientLog'
import {
  armLiveSurfaceNavigation,
  clearLiveSurfaceNavigation,
  peekLiveSurfaceNavigation,
} from '@/lib/liveSurfaceNavigation'

type LiveSurfaceRouter = {
  push: (href: Href) => void
  replace: (href: Href) => void
  dismissTo?: (href: Href) => void
}

function pathParts(path: string): { pathname: string; starting: boolean } {
  const [pathname = path, query = ''] = path.split('?')
  return { pathname, starting: new URLSearchParams(query).get('starting') === '1' }
}

/**
 * `/session/<id>` or `/conversation/<id>` for a live detail surface.
 * Start, pending, and attempt screens are not live replace targets.
 */
export function liveSurfaceKey(path: string): string | null {
  const { pathname, starting } = pathParts(path)
  if (pathname === '/session/new' || pathname === '/session/attempt') return null
  const match = /^\/(session|conversation)\/([^/]+)$/.exec(pathname)
  if (!match) return null
  const id = decodeURIComponent(match[2])
  if (match[1] === 'session' && (id.startsWith('pending_') || starting)) return null
  return `${match[1]}/${id}`
}

function landLiveSurface(router: LiveSurfaceRouter, resolvedPath: Href): void {
  clientLog.info('liveNav', 'land', {
    resolvedPath: String(resolvedPath),
    stackDepth,
    dismiss: stackDepth > 2 && Boolean(router.dismissTo),
  })
  if (stackDepth > 2 && router.dismissTo) {
    router.dismissTo('/')
    router.push(resolvedPath)
    return
  }
  router.replace(resolvedPath)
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
  clientLog.info('liveNav', 'openLiveSurface', {
    focusedPath,
    resolvedPath: String(resolvedPath),
    showing,
    target,
  })
  if (showing && target && showing === target) return
  if (showing) {
    const land = () => landLiveSurface(router, resolvedPath)
    armLiveSurfaceNavigation(land)
    land()
    const stillArmed = peekLiveSurfaceNavigation() === land
    clientLog.info('liveNav', 'after land()', { stillArmed })
    // iOS runs usePreventRemove after this function returns. Clearing here
    // made take() miss and the leave notice swallow the replace.
    if (stillArmed) {
      setTimeout(() => {
        if (peekLiveSurfaceNavigation() === land) {
          clientLog.info('liveNav', 'deferred clear')
          clearLiveSurfaceNavigation()
        }
      }, 250)
    }
    return
  }
  router.push(resolvedPath)
}

let focusedPath = '/'
let stackDepth = 1

/** Focused session, conversation, or hub writes this so a warm link can replace. */
export function rememberFocusedPath(path: string): void {
  focusedPath = path
}

export function currentFocusedPath(): string {
  return focusedPath
}

/** Root stack length, so a notification over a drill-in can dismiss back to home. */
export function rememberStackDepth(depth: number): void {
  stackDepth = depth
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
  clientLog.info('liveNav', 'openWarmLiveUrl', { focused, url })
  const session = sessionRouteFromUrl(url)
  if (session) {
    const resolved = await resolve(session)
    openLiveSurface(router, focused, resolved.path)
    return true
  }
  const conversation = conversationPathFromUrl(url)
  if (conversation) {
    openLiveSurface(router, focused, conversation)
    return true
  }
  return false
}
