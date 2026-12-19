import { Platform } from 'react-native'
import { renderHook } from '@testing-library/react-native'
import { useGlobalSearchParams, usePathname } from 'expo-router'
import { useSplitSelectedId } from '@/lib/webModal'

jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({
  __esModule: true,
  default: () => ({ width: 1600, height: 900, scale: 1, fontScale: 1 }),
}))

describe('useSplitSelectedId', () => {
  beforeEach(() => jest.replaceProperty(Platform, 'OS', 'web'))
  afterEach(() => jest.restoreAllMocks())

  it.each([
    ['/session/s1', {}, 's1'],
    ['/conversation/c1', {}, 'c1'],
    ['/session/attempt', { session: 's1' }, 's1'],
    ['/session/attempt', {}, null],
    ['/settings', { session: 's1' }, null],
  ])('reads %s with %j as %s', async (path, params, id) => {
    jest.mocked(usePathname).mockReturnValue(path)
    jest.mocked(useGlobalSearchParams).mockReturnValue(params)
    const { result } = await renderHook(() => useSplitSelectedId())
    expect(result.current).toBe(id)
  })
})
