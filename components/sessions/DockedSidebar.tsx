import React, { createContext, use, useEffect, useMemo, useRef, useState } from 'react'
import { Pressable, StyleSheet, View, type KeyDownEvent, type PointerEvent, type ViewStyle } from 'react-native'
import { useTranslation } from 'react-i18next'
import { useTheme } from '@/contexts/ThemeContext'
import { rtlMultiplier, useAppDirection } from '@/lib/rtl'
import { SIDEBAR_MIN_WIDTH, SIDEBAR_RAIL_WIDTH, clampSidebarWidth } from '@/lib/sidebarWidth'
import { useMaxSidebarWidth } from '@/lib/webModal'
import { useSettingsStore } from '@/stores/settings'

const KEYBOARD_STEP = 16

interface SidebarState {
  collapsed: boolean
  setCollapsed: (collapsed: boolean) => void
  width: number
}

const SidebarContext = createContext<SidebarState | null>(null)

/** The sidebar around the session list, or null where the list is a screen of its own. */
export const useDockedSidebar = () => use(SidebarContext)

interface Props {
  children: React.ReactNode
  /** Only the rail takes room; the list opens over the right pane. */
  overlay?: boolean
  /** Changes with every navigation, which closes a list opened over the right pane. */
  screen?: object | null
}

/** Web only: the docked session list, with a drag handle on its inner edge. Collapsed, it is a fixed icon rail. */
export function DockedSidebar({ children, overlay = false, screen = null }: Props) {
  const theme = useTheme()
  const { t } = useTranslation('sessions')
  const { isRTL } = useAppDirection()
  const savedCollapsed = useSettingsStore((s) => s.sidebarCollapsed)
  const setSavedCollapsed = useSettingsStore((s) => s.setSidebarCollapsed)
  // Opening over the pane is momentary, so it never touches the saved choice.
  const [openOver, setOpenOver] = useState<{ screen: object | null } | null>(null)
  const openedOver = overlay && openOver?.screen === screen
  const collapsed = overlay ? !openedOver : savedCollapsed
  const maxWidth = useMaxSidebarWidth()
  const savedWidth = useSettingsStore((s) => s.sidebarWidth)
  const setSidebarWidth = useSettingsStore((s) => s.setSidebarWidth)
  // Kept here while dragging: every settings write also goes to storage.
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const [highlighted, setHighlighted] = useState(false)
  const dragStart = useRef<{ x: number; width: number } | null>(null)
  const dockedWidth = clampSidebarWidth(savedWidth, maxWidth)
  const width = dragWidth ?? dockedWidth
  const towardsEnd = rtlMultiplier(isRTL)

  const sidebar = useMemo<SidebarState>(
    () => ({
      collapsed,
      setCollapsed: overlay ? (next) => setOpenOver(next ? null : { screen }) : setSavedCollapsed,
      // Not the live drag width: that would re-render the whole list on every pointer move.
      width: dockedWidth,
    }),
    [collapsed, overlay, screen, setSavedCollapsed, dockedWidth],
  )

  useEffect(() => {
    if (!openedOver) return
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenOver(null)
    }
    // On window, not document: an open Modal handles Escape on document and stops it there.
    window.addEventListener('keyup', onKeyUp)
    return () => window.removeEventListener('keyup', onKeyUp)
  }, [openedOver])

  const widthAt = (event: PointerEvent) => {
    const start = dragStart.current
    if (!start) return null
    return clampSidebarWidth(start.width + (event.nativeEvent.clientX - start.x) * towardsEnd, maxWidth)
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.nativeEvent.button !== 0) return
    event.preventDefault()
    // Capture keeps the drag alive when the pointer outruns the handle or leaves the window.
    if (event.currentTarget instanceof Element) event.currentTarget.setPointerCapture(event.nativeEvent.pointerId)
    dragStart.current = { x: event.nativeEvent.clientX, width: dockedWidth }
    setDragWidth(dockedWidth)
  }
  const onPointerMove = (event: PointerEvent) => {
    const next = widthAt(event)
    if (next != null) setDragWidth(next)
  }
  const endDrag = () => {
    dragStart.current = null
    setDragWidth(null)
  }
  const onPointerUp = (event: PointerEvent) => {
    const next = widthAt(event)
    // A plain click must not replace a wider width saved on a bigger window.
    if (next != null && next !== dragStart.current?.width) setSidebarWidth(next)
    endDrag()
  }
  const onKeyDown = (event: KeyDownEvent) => {
    const { key } = event.nativeEvent
    if (key !== 'ArrowLeft' && key !== 'ArrowRight') return
    event.preventDefault()
    const step = (key === 'ArrowRight' ? KEYBOARD_STEP : -KEYBOARD_STEP) * towardsEnd
    setSidebarWidth(clampSidebarWidth(dockedWidth + step, maxWidth))
  }

  return (
    // Above the right pane, so the rail's tooltips, the handle's outer half and an opened list are not covered.
    <View style={[styles.slot, overlay ? { width: SIDEBAR_RAIL_WIDTH } : null]}>
      {openedOver ? (
        <Pressable
          testID="sidebar-scrim"
          aria-hidden
          tabIndex={-1}
          onPress={() => setOpenOver(null)}
          style={[styles.scrim, webScrim]}
        />
      ) : null}
      <View
        testID="docked-sidebar"
        style={[
          styles.sidebar,
          { width: collapsed ? SIDEBAR_RAIL_WIDTH : width, borderColor: theme.border },
          openedOver ? styles.overPane : null,
        ]}
      >
        <SidebarContext value={sidebar}>{children}</SidebarContext>
        {collapsed ? null : (
          <View
            testID="sidebar-resize-handle"
            role="separator"
            tabIndex={0}
            aria-label={t('splitPane.resize')}
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={maxWidth}
            aria-valuenow={width}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={endDrag}
            onPointerEnter={() => setHighlighted(true)}
            onPointerLeave={() => setHighlighted(false)}
            onKeyDown={onKeyDown}
            style={[styles.handle, webHandle]}
          >
            <View
              style={[styles.line, highlighted || dragWidth != null ? { backgroundColor: theme.text.accent } : null]}
            />
          </View>
        )}
      </View>
    </View>
  )
}

// CSS that React Native's types don't know; this component renders on web only.
const webHandle = { cursor: 'col-resize', touchAction: 'none', userSelect: 'none' } as object as ViewStyle
const webScrim = { width: '100vw', cursor: 'auto' } as object as ViewStyle

const styles = StyleSheet.create({
  slot: { zIndex: 1 },
  scrim: { position: 'absolute', top: 0, bottom: 0, start: 0 },
  sidebar: { flex: 1, borderEndWidth: StyleSheet.hairlineWidth },
  overPane: { boxShadow: '0 0 32px rgba(0, 0, 0, 0.45)' },
  handle: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    end: -4,
    width: 8,
    alignItems: 'center',
    zIndex: 4,
  },
  line: { width: 2, flex: 1 },
})
