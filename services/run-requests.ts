import type { FlowDefinition, FlowStep } from '@threadbase-sh/agent-types'
import { clientLog } from '@/lib/clientLog'

export interface StartRequest {
  requestId: string
  status: 'awaiting_approval'
  projectPath: string
  message: string
  expiresAt: number
  flow: { name: string }
  definition?: FlowDefinition
}

export interface StartAnswer {
  status: 'started' | 'refused' | 'expired' | 'failed_to_start'
  sessionId?: string
}

function validStep(step: FlowStep): boolean {
  return !!step && typeof step.id === 'string' &&
    (step.kind === 'decision'
      ? step.role === undefined || typeof step.role === 'string'
      : (step.kind === 'agent' || step.kind === 'check') && typeof step.role === 'string') &&
    (step.instructions === undefined || typeof step.instructions === 'string') &&
    (step.label === undefined || typeof step.label === 'string' ||
      (!!step.label && typeof step.label === 'object' && Object.values(step.label).every(v => typeof v === 'string')))
}

export function pendingRequests(body: { requests: StartRequest[] }): StartRequest[] {
  if (!Array.isArray(body?.requests)) throw new Error('Invalid run request list')
  return body.requests.filter(r => {
    const valid = r?.status === 'awaiting_approval' && typeof r.requestId === 'string' && /^[\w-]+$/.test(r.requestId) &&
      typeof r.projectPath === 'string' && typeof r.message === 'string' && Number.isFinite(r.expiresAt) &&
      typeof r.flow?.name === 'string' && (r.definition === undefined ||
        (Array.isArray(r.definition?.steps) && r.definition.steps.length > 0 && r.definition.steps.every(validStep)))
    if (!valid) clientLog.warn('runRequests', 'Invalid pending request')
    return valid
  })
}
