import { createApiForServer } from '@/services/api-client'
import { authToken } from '@/services/authed-fetch'
import { wsManager } from '@/services/ws-client'
import { useServersStore } from '@/stores/servers'
import {
  parseDeviceRevokeResponse,
  parseDevicesResponse,
  type DeviceRevokeResponse,
  type DevicesResponse,
} from '@/types/devices'

export class DevicesParseError extends Error {
  constructor() {
    super('Server returned an unrecognized devices payload')
    this.name = 'DevicesParseError'
  }
}

export async function fetchDevices(
  serverId: string,
  signal?: AbortSignal,
): Promise<DevicesResponse> {
  const api = createApiForServer(serverId)
  const body = await api.get<object>('/api/devices', { signal })
  const parsed = parseDevicesResponse(body)
  if (!parsed) throw new DevicesParseError()
  return parsed
}

export async function revokeDevice(
  serverId: string,
  deviceId: string,
  rotateApiKey = false,
): Promise<DeviceRevokeResponse> {
  const api = createApiForServer(serverId)
  // eslint-disable-next-line i18next/no-literal-string -- URL query, never rendered
  const query = rotateApiKey ? '?rotateApiKey=1' : ''
  const body = await api.post<object>(`/api/devices/${encodeURIComponent(deviceId)}/revoke${query}`)
  const parsed = parseDeviceRevokeResponse(body)
  if (!parsed) throw new DevicesParseError()
  // Sent only when this phone presented the shared key, which stopped working
  // the moment the server rotated it.
  if (parsed.apiKey) {
    await useServersStore.getState().replaceApiKey(serverId, parsed.apiKey)
    const server = useServersStore.getState().servers[serverId]
    // The live socket's URL still carries the old key, and every redial would present it.
    if (server) {
      wsManager.connect(serverId, server.url, authToken(server), {
        serverPublicKey: server.serverPublicKey,
        requireEncryption: server.requireEncryption,
        publicUrl: server.publicUrl,
        relayUrl: server.relayUrl,
        relayDisabled: server.relayDisabled,
      })
    }
  }
  return parsed
}

export function formatDeviceEpoch(ms: number | null): string {
  if (ms == null) return '—'
  try {
    return new Date(ms).toISOString()
  } catch {
    return '—'
  }
}
