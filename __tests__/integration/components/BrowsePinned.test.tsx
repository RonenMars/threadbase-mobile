import React from 'react'
import { render, fireEvent } from '@testing-library/react-native'
import { Dimensions, StyleSheet } from 'react-native'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ThemeProvider } from '@/contexts/ThemeContext'
import BrowseScreen from '@/app/browse'
import type { PinnedDirEntry } from '@/lib/pinnedDirs'
import { useViewPrefsStore } from '@/stores/viewPrefs'

const mockParams: { current: { server: string; path?: string } } = { current: { server: 'srv_alpha' } }
const mockPush = jest.fn()
const mockBack = jest.fn()

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: jest.fn(), back: mockBack, navigate: jest.fn() }),
  useLocalSearchParams: () => mockParams.current,
  useGlobalSearchParams: () => ({}),
  useNavigation: () => ({ setOptions: jest.fn() }),
  useSegments: () => [],
  router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() },
  Redirect: () => null,
  Link: ({ children }: { children: React.ReactNode }) => children,
  Stack: { Screen: () => null },
  Tabs: { Screen: () => null },
}))

jest.mock('react-native-gesture-handler', () => {
  const ReactLib = require('react')
  const { View } = require('react-native')
  const noop: Record<string, () => unknown> = {}
  for (const k of ['activeOffsetX', 'failOffsetY', 'hitSlop', 'onEnd']) noop[k] = () => noop
  return {
    Gesture: { Pan: () => noop },
    GestureDetector: ({ children }: { children: React.ReactNode }) => ReactLib.createElement(View, {}, children),
  }
})

jest.mock('react-native-reanimated', () => ({ runOnJS: (fn: () => void) => fn }))

jest.mock('@/hooks/useBrowse', () => ({
  useBrowse: () => ({ data: { directories: [] }, isLoading: false, isError: false, error: null }),
  useCreateDirectory: () => ({ mutate: jest.fn(), isPending: false }),
}))

jest.mock('@/hooks/useSession', () => ({
  useSessions: () => ({ data: [], refetch: jest.fn(), isPending: false }),
}))

jest.mock('@/hooks/useProviderHealth', () => ({
  useProviderHealth: () => ({ data: { providers: [] }, isLoading: false }),
}))

const mockPinned: { current: { supported: boolean; dirs: PinnedDirEntry[] } } = {
  current: { supported: true, dirs: [] },
}
const mockPin = jest.fn()
const mockUnpin = jest.fn()
jest.mock('@/hooks/usePinnedDirs', () => ({
  usePinnedDirs: () => mockPinned.current,
  usePinDir: () => ({ mutate: mockPin, isPending: false }),
  useUnpinDir: () => ({ mutate: mockUnpin, isPending: false }),
}))

const PROJ: PinnedDirEntry = { path: '/root/proj', name: 'proj', relativePath: 'proj' }

function screenWithClient(qc: QueryClient) {
  return (
    <ThemeProvider>
      <QueryClientProvider client={qc}>
        <BrowseScreen />
      </QueryClientProvider>
    </ThemeProvider>
  )
}

async function renderScreen() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return await render(screenWithClient(qc))
}

beforeEach(() => {
  jest.clearAllMocks()
  mockParams.current = { server: 'srv_alpha' }
  mockPinned.current = { supported: true, dirs: [] }
  useViewPrefsStore.setState({ pinnedOpen: true })
})

describe('BrowseScreen — pinned folders', () => {
  it('shows no pinning at all on a server without pinnedDirs', async () => {
    mockPinned.current = { supported: false, dirs: [] }
    const { queryByTestId, queryByText } = await renderScreen()
    expect(queryByTestId('browse-pin-toggle')).toBeNull()
    expect(queryByText(/Pinned/)).toBeNull()
  })

  it('offers the pin toggle but no section before anything is pinned', async () => {
    const { getByTestId, queryByText } = await renderScreen()
    expect(getByTestId('browse-pin-toggle').props.accessibilityLabel).toBe('Pin this folder')
    expect(queryByText(/Pinned/)).toBeNull()
  })

  it('pins the folder being browsed by its browse path', async () => {
    mockParams.current = { server: 'srv_alpha', path: 'proj/sub' }
    const { getByTestId } = await renderScreen()
    fireEvent.press(getByTestId('browse-pin-toggle'))
    expect(mockPin).toHaveBeenCalledWith('proj/sub', expect.anything())
    expect(mockUnpin).not.toHaveBeenCalled()
  })

  it('unpins the folder being browsed when it is already pinned', async () => {
    mockParams.current = { server: 'srv_alpha', path: 'proj' }
    mockPinned.current = { supported: true, dirs: [PROJ] }
    const { getByTestId } = await renderScreen()
    expect(getByTestId('browse-pin-toggle').props.accessibilityLabel).toBe('Unpin this folder')
    fireEvent.press(getByTestId('browse-pin-toggle'))
    expect(mockUnpin).toHaveBeenCalledWith('/root/proj', expect.anything())
    expect(mockPin).not.toHaveBeenCalled()
  })

  it('lists pins and starts a session from one', async () => {
    mockPinned.current = { supported: true, dirs: [PROJ] }
    const raf = jest.spyOn(global, 'requestAnimationFrame').mockImplementation((cb) => {
      cb(0)
      return 0
    })
    const { getByText, getByTestId, queryByText } = await renderScreen()
    expect(getByTestId('provider-selector')).toBeTruthy()
    expect(queryByText('Pinned (1)')).toBeNull()
    await fireEvent.press(getByTestId('browse-folder-menu'))
    expect(getByText('Pinned (1)')).toBeTruthy()
    fireEvent.press(getByTestId('pinned-dir-/root/proj'))
    expect(mockBack).toHaveBeenCalled()
    expect(mockPush).toHaveBeenCalledWith(expect.stringContaining(`path=${encodeURIComponent('/root/proj')}`))
    raf.mockRestore()
  })

  it('dismisses the menu without starting a session', async () => {
    mockPinned.current = { supported: true, dirs: [PROJ] }
    const { getByTestId, queryByText } = await renderScreen()
    await fireEvent.press(getByTestId('browse-folder-menu'))
    await fireEvent.press(getByTestId('browse-folder-menu-dismiss'))
    expect(queryByText('Pinned (1)')).toBeNull()
    expect(mockPush).not.toHaveBeenCalled()
  })

  it('stays closed when the last pin disappears and a new pin arrives', async () => {
    mockPinned.current = { supported: true, dirs: [PROJ] }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { getByTestId, queryByTestId, rerender } = await render(screenWithClient(qc))
    await fireEvent.press(getByTestId('browse-folder-menu'))
    expect(getByTestId('browse-folder-menu-content')).toBeTruthy()

    mockPinned.current = { supported: true, dirs: [] }
    await rerender(screenWithClient(qc))
    expect(queryByTestId('browse-folder-menu')).toBeNull()

    mockPinned.current = { supported: true, dirs: [PROJ] }
    await rerender(screenWithClient(qc))
    expect(getByTestId('browse-folder-menu')).toBeTruthy()
    expect(queryByTestId('browse-folder-menu-content')).toBeNull()
  })

  it('unpins from the row button without starting a session', async () => {
    mockPinned.current = { supported: true, dirs: [PROJ] }
    const { getByTestId } = await renderScreen()
    await fireEvent.press(getByTestId('browse-folder-menu'))
    await fireEvent.press(getByTestId('unpin-dir-/root/proj'))
    expect(mockUnpin).toHaveBeenCalledWith('/root/proj', expect.anything())
    expect(mockPush).not.toHaveBeenCalled()
  })

  describe('with more pins than the preview shows', () => {
    const MANY: PinnedDirEntry[] = Array.from({ length: 5 }, (_, i) => ({
      path: `/root/p${i}`,
      name: `p${i}`,
      relativePath: `p${i}`,
    }))

    it('previews three pins and offers Display all for the rest', async () => {
      mockPinned.current = { supported: true, dirs: MANY }
      const { getByTestId, queryByTestId } = await renderScreen()
      await fireEvent.press(getByTestId('browse-folder-menu'))
      expect(getByTestId('pinned-dir-/root/p2')).toBeTruthy()
      expect(queryByTestId('pinned-dir-/root/p3')).toBeNull()
      expect(getByTestId('pinned-dirs-display-all')).toBeTruthy()
    })

    it('hides Display all when there are three or fewer pins', async () => {
      mockPinned.current = { supported: true, dirs: MANY.slice(0, 3) }
      const { getByTestId, queryByTestId } = await renderScreen()
      await fireEvent.press(getByTestId('browse-folder-menu'))
      expect(queryByTestId('pinned-dirs-display-all')).toBeNull()
    })

    it('lists every pin in the Display all modal and starts a session from one', async () => {
      mockPinned.current = { supported: true, dirs: MANY }
      const raf = jest.spyOn(global, 'requestAnimationFrame').mockImplementation((cb) => {
        cb(0)
        return 0
      })
      const { getByTestId, getByText } = await renderScreen()
      await fireEvent.press(getByTestId('browse-folder-menu'))
      await fireEvent.press(getByTestId('pinned-dirs-display-all'))
      expect(getByText('Pinned directories')).toBeTruthy()
      expect(getByTestId('recent-dir-row-/root/p4')).toBeTruthy()
      await fireEvent.press(getByTestId('recent-dir-row-/root/p4'))
      expect(mockPush).toHaveBeenCalledWith(expect.stringContaining(`path=${encodeURIComponent('/root/p4')}`))
      raf.mockRestore()
    })

    it('unpins a hidden pin from the modal without starting a session', async () => {
      mockPinned.current = { supported: true, dirs: MANY }
      const { getByTestId } = await renderScreen()
      await fireEvent.press(getByTestId('browse-folder-menu'))
      await fireEvent.press(getByTestId('pinned-dirs-display-all'))
      await fireEvent.press(getByTestId('unpin-dir-row-/root/p4'))
      expect(mockUnpin).toHaveBeenCalledWith('/root/p4', expect.anything())
      expect(mockPush).not.toHaveBeenCalled()
    })
  })

  it('caps the expanded pinned list at a quarter of the screen height', async () => {
    mockPinned.current = { supported: true, dirs: [PROJ] }
    const { getByTestId } = await renderScreen()
    await fireEvent.press(getByTestId('browse-folder-menu'))
    const { height } = Dimensions.get('window')
    expect(StyleSheet.flatten(getByTestId('pinned-dirs-list').props.style).maxHeight).toBe(Math.round(height * 0.25))
  })
})
