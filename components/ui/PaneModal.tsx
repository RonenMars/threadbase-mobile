import React from 'react'
import { Modal, Platform, StyleSheet, View, useWindowDimensions, type ModalProps, type ViewStyle } from 'react-native'
import { useTheme } from '@/contexts/ThemeContext'
import { layoutDirectionStyle, useAppDirection } from '@/lib/rtl'
import { WEB_FRAME_GUTTER, WEB_MAX_CONTENT_WIDTH, WEB_SPLIT_MIN_WIDTH, useSplitListWidth } from '@/lib/webModal'

// Padding that puts a full-window overlay exactly over the pane the screen
// lives in: the centered 768px frame, or the right pane when the list is docked.
function useWebPaneInset(): ViewStyle | null {
  const { width } = useWindowDimensions()
  const { direction } = useAppDirection()
  const listWidth = useSplitListWidth()
  if (width <= WEB_MAX_CONTENT_WIDTH) return null
  if (width < WEB_SPLIT_MIN_WIDTH) {
    return { paddingHorizontal: (width - WEB_MAX_CONTENT_WIDTH) / 2, paddingVertical: WEB_FRAME_GUTTER }
  }
  // A Modal is a new root, so it needs the app's direction to mirror paddingStart.
  return {
    ...layoutDirectionStyle(direction),
    paddingVertical: WEB_FRAME_GUTTER,
    paddingStart: WEB_FRAME_GUTTER + listWidth,
    paddingEnd: WEB_FRAME_GUTTER,
  }
}

/**
 * A full-screen `Modal` that stays inside its pane on wide web windows. RN Web
 * renders every Modal over the whole browser window, so a "full screen" sheet
 * stretched to 2500px; native and narrow web are unchanged.
 */
export function PaneModal(props: ModalProps) {
  return Platform.OS === 'web' ? <WebPaneModal {...props} /> : <Modal {...props} />
}

function WebPaneModal({ children, ...props }: ModalProps) {
  const theme = useTheme()
  const inset = useWebPaneInset()
  if (!inset) return <Modal {...props}>{children}</Modal>
  return (
    <Modal {...props} transparent presentationStyle={undefined}>
      <View style={[styles.scrim, inset]}>
        <View style={[styles.pane, { backgroundColor: theme.bg.primary, borderColor: theme.border }]}>{children}</View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(0, 0, 0, 0.45)' },
  pane: { flex: 1, borderRadius: 16, borderWidth: StyleSheet.hairlineWidth, overflow: 'hidden' },
})
