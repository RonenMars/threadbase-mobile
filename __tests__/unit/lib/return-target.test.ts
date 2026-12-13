import { Platform } from 'react-native'
import { saveReturnTarget, takeReturnTarget } from '@/lib/return-target'
import { useServersStore } from '@/stores/servers'

const store = new Map<string, string>()
const working = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
}
const blocked = {
  getItem: () => {
    throw new Error('SecurityError')
  },
  setItem: () => {
    throw new Error('SecurityError')
  },
  removeItem: () => {
    throw new Error('SecurityError')
  },
}

function pageAt(href: string) {
  const [pathname, query] = href.split('?')
  Object.defineProperty(window, 'location', {
    value: { pathname, search: query ? `?${query}` : '' },
    configurable: true,
  })
}
function useStorage(value: typeof working | typeof blocked) {
  Object.defineProperty(window, 'sessionStorage', { value, configurable: true })
}

beforeEach(() => {
  store.clear()
  useStorage(working)
  jest.replaceProperty(Platform, 'OS', 'web')
  useServersStore.setState({ activeServerIds: ['srv_mine'] })
})
afterEach(() => {
  jest.restoreAllMocks()
  Reflect.deleteProperty(window, 'location')
  Reflect.deleteProperty(window, 'sessionStorage')
})

it.each([
  '/session/abc?server=srv_mine',
  '/conversation/abc?server=srv_mine&search=foo',
  '/session/abc',
  '/session/codex%3A12',
])('returns %s once', (href) => {
  pageAt(href)
  saveReturnTarget()
  expect(takeReturnTarget()).toBe(href)
  expect(takeReturnTarget()).toBeNull()
})

it('drops a link to a server that is not connected', () => {
  pageAt('/session/abc?server=srv_other')
  saveReturnTarget()
  expect(store.size).toBe(1)
  expect(takeReturnTarget()).toBeNull()
  expect(store.size).toBe(0)
})

it.each([
  '/',
  '/settings',
  '/pair?url=https%3A%2F%2Fa.test&token=pt_x',
  '//example.com',
  '//session/abc',
  '/session/../settings',
  '/session/%2E%2E',
  '/session/a%2Fb',
  '/session/%',
  '/session/abc/extra',
  '/session/new?server=srv_mine&path=/tmp',
  '/session/%6Eew?path=/tmp',
  '/session/',
])('does not save %s', (href) => {
  pageAt(href)
  saveReturnTarget()
  expect(store.size).toBe(0)
})

it.each([
  '/session/new',
  '/session/..',
  '/conversation/%2e%2e',
  '/session/a/b',
  '/settings',
])('does not open %s when the tab already holds it', (saved) => {
  store.set('threadbase_return_target', saved)
  expect(takeReturnTarget()).toBeNull()
  expect(store.size).toBe(0)
})

it('keeps the earlier link when a page that cannot be saved is opened', () => {
  pageAt('/session/abc')
  saveReturnTarget()
  pageAt('/')
  saveReturnTarget()
  expect(takeReturnTarget()).toBe('/session/abc')
})

it('behaves as if nothing was saved when the browser blocks storage', () => {
  useStorage(blocked)
  pageAt('/session/abc')
  expect(() => saveReturnTarget()).not.toThrow()
  expect(takeReturnTarget()).toBeNull()
})

it('does nothing on iOS', () => {
  pageAt('/session/abc')
  saveReturnTarget()
  jest.replaceProperty(Platform, 'OS', 'ios')
  expect(takeReturnTarget()).toBeNull()
  store.clear()
  saveReturnTarget()
  expect(store.size).toBe(0)
})
