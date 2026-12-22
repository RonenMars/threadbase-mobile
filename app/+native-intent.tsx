import { router } from 'expo-router'
import { resolveTapRoute } from '@/lib/coldStartDeepLink'
import { clientLog } from '@/lib/clientLog'
import { currentFocusedPath, openWarmLiveUrl } from '@/lib/openLiveSurface'
import { createApiForServer } from '@/services/api-client'
import type { Session } from '@/types/api'

function fetchSessionForTap(sessionId: string, serverId: string) {
  return createApiForServer(serverId).get<Session>(`/api/sessions/${sessionId}`)
}

/**
 * Warm `threadbase://` opens arrive here before Expo Router navigates.
 * Returning null keeps the current screen until `openWarmLiveUrl` applies the
 * same push-or-replace rule as a notification tap. Cold start (`initial`)
 * stays on the existing launch path in AuthGate.
 */
export async function redirectSystemPath({
  path,
  initial,
}: {
  path: string
  initial: boolean
}): Promise<string | null> {
  if (initial) return path
  try {
    const focused = currentFocusedPath()
    clientLog.info('liveNav', 'redirectSystemPath', { path, focused })
    const handled = await openWarmLiveUrl(
      router,
      focused,
      path,
      (target) => resolveTapRoute(target, fetchSessionForTap),
    )
    clientLog.info('liveNav', 'redirectSystemPath done', { handled })
    return handled ? null : path
  } catch (err) {
    clientLog.warn('liveNav', 'redirectSystemPath failed', {
      err: err instanceof Error ? err.message : String(err),
    })
    return path
  }
}
