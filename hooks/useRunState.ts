import { useQuery } from '@tanstack/react-query'
import { getAttemptOutput, getRunState } from '@/services/api-client'

export const runStateKey = (serverId: string, sessionId: string) => ['run', serverId, sessionId]

/**
 * The session's latest run as the server has it. The worker writes a step into it
 * before the frame about that step goes out, so reading it again on each frame is
 * enough, and nothing has to be pieced together from the frames themselves.
 */
export function useRunState(serverId: string, sessionId: string) {
  return useQuery({
    queryKey: runStateKey(serverId, sessionId),
    queryFn: () => getRunState(serverId, sessionId),
    staleTime: 0,
    retry: false,
    meta: { persist: false, silentError: true },
  })
}

export interface AttemptRef {
  serverId: string
  sessionId: string
  turnId: string
  step: string
  attempt: number
}

/** One attempt's output. Null when the server answers for a newer run than the one asked about. */
export function useAttemptOutput({ serverId, sessionId, turnId, step, attempt }: AttemptRef) {
  return useQuery({
    queryKey: ['run-attempt', serverId, sessionId, turnId, step, attempt],
    queryFn: async () => {
      const read = await getAttemptOutput(serverId, sessionId, step, attempt)
      return read.turnId === turnId ? read.output : null
    },
    staleTime: 0,
    retry: false,
    meta: { persist: false, silentError: true },
  })
}
