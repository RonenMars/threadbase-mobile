import React, { useRef, useState } from 'react'
import { StyleSheet, View, type KeyDownEvent, type PointerEvent, type ViewStyle } from 'react-native'
import { useTranslation } from 'react-i18next'
import { useTheme } from '@/contexts/ThemeContext'
import { rtlMultiplier, useAppDirection } from '@/lib/rtl'
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, SIDEBAR_RAIL_WIDTH, clampSidebarWidth } from '@/lib/sidebarWidth'
import { useSettingsStore } from '@/stores/settings'

const KEYBOARD_STEP = 16

/** Web only: the docked session list, with a drag handle on its inner edge. Collapsed, it is a fixed icon rail. */
export function DockedSidebar({ children }: { children: React.ReactNode }) {
  const theme = useTheme()
  const { t } = useTranslation('sessions')
  const { isRTL } = useAppDirection()
  const collapsed = useSettingsStore((s) => s.sidebarCollapsed)
  const savedWidth = useSettingsStore((s) => s.sidebarWidth)
  const setSidebarWidth = useSettingsStore((s) => s.setSidebarWidth)
  // Kept here while dragging: every settings write also goes to storage.
  const [dragWidth, setDragWidth] = useState<number | null>(null)
  const [highlighted, setHighlighted] = useState(false)
  const dragStart = useRef<{ x: number; width: number } | null>(null)
  const width = dragWidth ?? savedWidth
  const towardsEnd = rtlMultiplier(isRTL)

  const widthAt = (event: PointerEvent) => {
    const start = dragStart.current
    if (!start) return null
    return clampSidebarWidth(start.width + (event.nativeEvent.clientX - start.x) * towardsEnd)
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.nativeEvent.button !== 0) return
    event.preventDefault()
    // Capture keeps the drag alive when the pointer outruns the handle or leaves the window.
    if (event.currentTarget instanceof Element) event.currentTarget.setPointerCapture(event.nativeEvent.pointerId)
    dragStart.current = { x: event.nativeEvent.clientX, width: savedWidth }
    setDragWidth(savedWidth)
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
    if (next != null) setSidebarWidth(next)
    endDrag()
  }
  const onKeyDown = (event: KeyDownEvent) => {
    const { key } = event.nativeEvent
    if (key !== 'ArrowLeft' && key !== 'ArrowRight') return
    event.preventDefault()
    const step = (key === 'ArrowRight' ? KEYBOARD_STEP : -KEYBOARD_STEP) * towardsEnd
    setSidebarWidth(savedWidth + step)
  }

  return (
    // Above the right pane, so the rail's tooltips and the handle's outer half are not covered.
    <View
      testID="docked-sidebar"
      style={[styles.sidebar, { width: collapsed ? SIDEBAR_RAIL_WIDTH : width, borderColor: theme.border }]}
    >
      {children}
      {collapsed ? null : (
        <View
          testID="sidebar-resize-handle"
          role="separator"
          tabIndex={0}
          aria-label={t('splitPane.resize')}
          aria-valuemin={SIDEBAR_MIN_WIDTH}
          aria-valuemax={SIDEBAR_MAX_WIDTH}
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
  )
}

// CSS that React Native's types don't know; this component renders on web only.
const webHandle = { cursor: 'col-resize', touchAction: 'none', userSelect: 'none' } as object as ViewStyle

const styles = StyleSheet.create({
  sidebar: { borderEndWidth: StyleSheet.hairlineWidth, zIndex: 1 },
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
