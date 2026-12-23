import { useEffect, useState } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { useIsFocused } from 'expo-router'
import { listRunRequests } from '@/services/api-client'
import { wsManager } from '@/services/ws-client'
import { useServersStore } from '@/stores/servers'
import type { StartRequest } from '@/services/run-requests'

const requestKey = (serverId: string) => ['run-requests', serverId]

export function useRunRequests(requestId?: string, serverId?: string) {
  const client = useQueryClient()
  const focused = useIsFocused()
  const active = useServersStore(s => requestId ? s.activeServerIds : s.displayedServerIds)
  const servers = useServersStore(s => s.servers)
  const ids = active.filter(id => (!serverId || id === serverId) && servers[id]?.serverInfo?.flows !== undefined)
  const queries = useQueries({
    queries: ids.map(id => ({
      queryKey: requestKey(id),
      queryFn: () => listRunRequests(id),
      enabled: focused && (servers[id].isConnected || !!requestId),
      retry: false,
      meta: { persist: false, silentError: true },
    })),
  })
  // onAll subscribes only to clients already created when the effect runs.
  const connections = JSON.stringify(ids.filter(id => servers[id].isConnected))
  useEffect(() => {
    if (!focused || ids.length === 0) return
    return wsManager.onAll('run_request_changed', msg => {
      void client.invalidateQueries({ queryKey: requestKey(msg.serverId) })
    })
  }, [client, focused, connections, ids.length])

  const [now, setNow] = useState(Date.now)
  const requests = queries.flatMap(({ data }, i) =>
    (data ?? []).filter(r => (!requestId || requestId === r.requestId) && r.expiresAt > now)
      .map(request => ({ request, serverId: ids[i] })),
  ).sort((a, b) => a.request.expiresAt - b.request.expiresAt)
  const next = requests[0]?.request.expiresAt
  useEffect(() => {
    if (!next) return
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()))
    return () => clearTimeout(timer)
  }, [next, now])

  function remove(id: string, answered: string) {
    client.setQueryData<StartRequest[]>(requestKey(id), rows => rows?.filter(r => r.requestId !== answered))
    void client.invalidateQueries({ queryKey: requestKey(id) })
  }
  return { requests, remove, loading: queries.some(q => q.isLoading), failed: queries.some(q => q.isError) }
}
