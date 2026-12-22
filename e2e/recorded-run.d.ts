import type { ProgressEvent } from '@threadbase-sh/agent-types'
import type { WSMessage } from '@/services/ws-client'
import type { LiveRunState } from '@/types/api'

export function eventsFor(run: { sessionId: string; turnId: string }): ProgressEvent[]
export function stopEvents(events: ProgressEvent[]): ProgressEvent[]
export function foldRun(events: ProgressEvent[]): LiveRunState
export function attemptOutput(events: ProgressEvent[], step: string, attempt: number): string | undefined
export function frameFor(event: ProgressEvent): WSMessage
export function questionFrame(event: ProgressEvent, state?: 'open' | 'resolved'): import('@/types/api').PromptEventWsMessage
