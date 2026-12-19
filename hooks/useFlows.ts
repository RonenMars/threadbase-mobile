import { useQuery } from '@tanstack/react-query'
import { createApiForServer, getFlows } from '@/services/api-client'
import { useServersStore } from '@/stores/servers'
import { useSettingsStore } from '@/stores/settings'
import type { Session } from '@/types/api'

/**
 * Whether a start on this server asks for a flow. The field being there is the
 * answer, not its value: `false` only means no worker has listed its flows yet,
 * and reading the list is what finds out.
 */
export function useFlowsOffered(serverId: string | undefined): boolean {
  const enabled = useSettingsStore((s) => s.multiAgentSessions)
  const flows = useServersStore((s) => (serverId ? s.servers[serverId]?.serverInfo?.flows : undefined))
  return enabled && flows !== undefined
}

export function useFlows(serverId: string) {
  return useQuery({
    queryKey: ['flows', serverId],
    queryFn: () => getFlows(serverId),
    staleTime: 0,
    retry: false,
    // The picker says it on its own line.
    meta: { persist: false, silentError: true },
  })
}

/** Sessions in one folder whose latest run stopped, failed or is still going. */
export function useUnfinishedSessions(serverId: string, folder: string) {
  return useQuery({
    queryKey: ['sessions-unfinished', serverId, folder],
    queryFn: () => createApiForServer(serverId).get<Session[]>(`/api/sessions?unfinishedIn=${encodeURIComponent(folder)}`),
    staleTime: 0,
    retry: false,
    meta: { persist: false, silentError: true },
  })
}
