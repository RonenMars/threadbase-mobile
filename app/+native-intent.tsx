import { router } from 'expo-router'
import { resolveTapRoute } from '@/lib/coldStartDeepLink'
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
    const handled = await openWarmLiveUrl(
      router,
      currentFocusedPath(),
      path,
      (target) => resolveTapRoute(target, fetchSessionForTap),
    )
    return handled ? null : path
  } catch {
    return path
  }
}
