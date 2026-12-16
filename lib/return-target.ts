import { Platform } from 'react-native'
import type { Href } from 'expo-router'
import { useServersStore } from '@/stores/servers'

const KEY = 'threadbase_return_target'

/**
 * The link as given when it names one existing session or conversation, else
 * null. The stored value is navigated to later, so nothing else may pass:
 * `/session/new` starts work, and a path that decodes to `..` goes elsewhere.
 */
function parseTarget(path: string, search: string): Href | null {
  const [, screen, rawId] = /^\/(session|conversation)\/([^/]+)$/.exec(path) ?? []
  if (!screen) return null
  const id = decodeURIComponent(rawId)
  if (id.includes('/') || id === '.' || id === '..') return null
  if (screen === 'session' && id === 'new') return null
  return `${path}${search}` as Href
}

/**
 * Remembers the session or conversation link a browser visitor opened before
 * connecting a server. The tab's own storage, so it never outlives the tab.
 */
export function saveReturnTarget(): void {
  if (Platform.OS !== 'web') return
  try {
    const target = parseTarget(window.location.pathname, window.location.search)
    if (target) window.sessionStorage.setItem(KEY, String(target))
  } catch {
    // Storage is blocked or the address is malformed: carry on with no link.
  }
}

/** The remembered link, once. Null when it names a server that isn't connected. */
export function takeReturnTarget(): Href | null {
  if (Platform.OS !== 'web') return null
  try {
    const saved = window.sessionStorage.getItem(KEY)
    window.sessionStorage.removeItem(KEY)
    if (!saved) return null
    const [path, query = ''] = saved.split('?')
    const server = new URLSearchParams(query).get('server')
    if (server && !useServersStore.getState().activeServerIds.includes(server)) return null
    return parseTarget(path, query && `?${query}`)
  } catch {
    return null
  }
}
