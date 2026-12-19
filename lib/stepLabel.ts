import type { FlowLabel } from '@threadbase-sh/agent-types'

/** A step's name as the flow's author wrote it: the app's language, then English, then the step id. */
export function stepLabel(step: { id: string; label?: FlowLabel }, language: string): string {
  const { id, label } = step
  return (typeof label === 'string' ? label : (label?.[language] ?? label?.en)) || id
}
