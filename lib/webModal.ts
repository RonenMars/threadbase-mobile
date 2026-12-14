import { Platform, useWindowDimensions, type ViewStyle } from 'react-native'
import { usePathname } from 'expo-router'
import { SIDEBAR_RAIL_WIDTH, clampSidebarWidth, maxSidebarWidth } from '@/lib/sidebarWidth'
import { useSettingsStore } from '@/stores/settings'

// Web only: the layout is phone-first, so on a wide browser window it keeps a
// tablet-width card centered instead of stretching rows and the FAB edge to edge.
export const WEB_MAX_CONTENT_WIDTH = 768
export const WEB_FRAME_GUTTER = 24
// From here up the frame fills the window and the session list sits beside the open screen.
export const WEB_SPLIT_MIN_WIDTH = 800
// Below this (half of a laptop screen) an open screen gets the room: only the
// list's icon rail stays beside it, and the list opens over it.
const WEB_DOCK_MIN_WIDTH = 1100

export function useWebSplit(): boolean {
  const { width } = useWindowDimensions()
  return Platform.OS === 'web' && width >= WEB_SPLIT_MIN_WIDTH
}

/** Whether the list opens over the right pane instead of beside it. With nothing open there it docks. */
export function useSplitListOverlay(): boolean {
  const { width } = useWindowDimensions()
  const pathname = usePathname()
  return useWebSplit() && width < WEB_DOCK_MIN_WIDTH && pathname !== '/'
}

/** The widest the list may be drawn in this window. */
export function useMaxSidebarWidth(): number {
  return maxSidebarWidth(useWindowDimensions().width - 2 * WEB_FRAME_GUTTER)
}

/** Width the list takes from the right pane: the user's width, or the icon rail when collapsed or overlaid. */
export function useSplitListWidth(): number {
  const overlay = useSplitListOverlay()
  const maxWidth = useMaxSidebarWidth()
  const collapsed = useSettingsStore((s) => s.sidebarCollapsed)
  const savedWidth = useSettingsStore((s) => s.sidebarWidth)
  return overlay || collapsed ? SIDEBAR_RAIL_WIDTH : clampSidebarWidth(savedWidth, maxWidth)
}

/** The session or conversation open in the right pane, so the docked list can mark its row. */
export function useSplitSelectedId(): string | null {
  const split = useWebSplit()
  const pathname = usePathname()
  if (!split) return null
  return /^\/(?:session|conversation)\/([^/?]+)/.exec(pathname)?.[1] ?? null
}

/** Whether a list row is the one open in the right pane; a session also matches its bound conversation. */
export function isSplitSelected(
  selectedId: string | null,
  item: { id: string; boundConversationId?: string | null; conversationId?: string | null },
): boolean {
  if (selectedId == null) return false
  return item.id === selectedId || item.boundConversationId === selectedId || item.conversationId === selectedId
}

/**
 * RN `Modal` renders outside the web layout's 768px frame, so a full-width card
 * would span the whole browser window. Spread into a modal's card or sheet style.
 */
export const webModalWidth: ViewStyle =
  Platform.OS === 'web' ? { width: '100%', maxWidth: 520, alignSelf: 'center' } : {}

/** Like `webModalWidth`, for a sheet attached to the screen's bottom edge: it takes the frame's width. */
export const webSheetWidth: ViewStyle =
  Platform.OS === 'web' ? { width: '100%', maxWidth: WEB_MAX_CONTENT_WIDTH, alignSelf: 'center' } : {}

/**
 * Padding for a full-window overlay so content anchored to its edges (a header
 * dropdown) lands at the web frame's edges, not the browser window's.
 */
export function useWebFrameInset(): ViewStyle | null {
  const { width } = useWindowDimensions()
  if (Platform.OS !== 'web' || width <= WEB_MAX_CONTENT_WIDTH) return null
  if (width >= WEB_SPLIT_MIN_WIDTH) return { paddingHorizontal: WEB_FRAME_GUTTER, paddingTop: WEB_FRAME_GUTTER }
  return { paddingHorizontal: (width - WEB_MAX_CONTENT_WIDTH) / 2, paddingTop: WEB_FRAME_GUTTER }
}
