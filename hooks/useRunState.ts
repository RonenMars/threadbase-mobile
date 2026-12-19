import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query'
import { getAttemptOutput, getRunState } from '@/services/api-client'
import type { LiveRunState, RunState } from '@/types/api'

export const runStateKey = (serverId: string, sessionId: string) => ['run', serverId, sessionId]

/** `outOfDate`: the worker no longer answers for this run, so these are the steps as last read. */
export type RunRead = (LiveRunState & { outOfDate?: boolean }) | Extract<RunState, { stale: true }>

/** A server that left a list out costs its part of the screen, not the screen. */
function withLists(run: RunState | null): RunState | null {
  if (!run || run.stale) return run
  return { ...run, steps: run.steps ?? [], attempts: run.attempts ?? [], overruled: run.overruled ?? [] }
}

/**
 * The session's latest run as the server has it. The worker writes a step into it
 * before the frame about that step goes out, so reading it again on each frame is
 * enough, and nothing has to be pieced together from the frames themselves.
 */
export function useRunState(serverId: string, sessionId: string) {
  const qc = useQueryClient()
  return useQuery({
    queryKey: runStateKey(serverId, sessionId),
    queryFn: async (): Promise<RunRead | null> => {
      const read = withLists(await getRunState(serverId, sessionId))
      const prev = qc.getQueryData<RunRead | null>(runStateKey(serverId, sessionId))
      if (!read?.stale || !prev || prev.stale || prev.turnId !== read.turnId) return read
      return { ...prev, outOfDate: true, ending: read.ending ?? prev.ending }
    },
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

/** One attempt's output. Null when the server answers for a newer run than the one asked about. Reads nothing without a ref. */
export function useAttemptOutput(ref: AttemptRef | undefined) {
  return useQuery({
    queryKey: ['run-attempt', ref?.serverId, ref?.sessionId, ref?.turnId, ref?.step, ref?.attempt],
    queryFn: ref
      ? async () => {
          const read = await getAttemptOutput(ref.serverId, ref.sessionId, ref.step, ref.attempt)
          return read.turnId === ref.turnId ? read.output : null
        }
      : skipToken,
    staleTime: 0,
    retry: false,
    meta: { persist: false, silentError: true },
  })
}
