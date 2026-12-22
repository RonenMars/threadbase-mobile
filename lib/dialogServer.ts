import type { ServerConfig } from '@/types/api'

// Polling replaces server objects. Only a change of target or credentials
// invalidates an interaction, not an updated status or serverInfo.
export function sameDialogServer(previous: ServerConfig, current: ServerConfig | undefined) {
  return current !== undefined && previous.id === current.id && previous.url === current.url &&
    previous.apiKey === current.apiKey && previous.deviceId === current.deviceId &&
    previous.deviceToken === current.deviceToken && previous.serverPublicKey === current.serverPublicKey
}
