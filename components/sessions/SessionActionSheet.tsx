import React, { useState } from 'react'
import { Modal, Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native'
import type { IconProps } from 'phosphor-react-native'
import { useTranslation } from 'react-i18next'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { useReduceMotion } from '@/hooks/useAccessibilitySettings'
import { textDirectionStyle, useAppDirection, useDirectionStyle } from '@/lib/rtl'
import { webSheetWidth } from '@/lib/webModal'

export interface SessionActionItem {
  key: string
  label: string
  hint?: string
  icon: React.ComponentType<IconProps>
  onPress: () => void
  destructive?: boolean
  /** Starts the End session group. */
  endSection?: boolean
  dividerBefore?: boolean
  testID?: string
}

/** Window-space box of the ⋮ button that opened the menu. */
export interface MenuAnchor {
  x: number
  y: number
  width: number
  height: number
}

const POPOVER_WIDTH = 280
const POPOVER_GAP = 4
const POPOVER_MARGIN = 8

interface Props {
  visible: boolean
  title: string
  /** "Agent · status · server". */
  meta: string
  items: SessionActionItem[]
  /** On web, a tap on ⋮ opens a popover at the button instead of the bottom sheet. */
  anchor?: MenuAnchor | null
  onClose: () => void
}

/** Menu behind a session card's ⋮ and long-press: a bottom sheet, or on web a popover at the ⋮. */
export function SessionActionSheet({ visible, title, meta, items, anchor, onClose }: Props) {
  const { t } = useTranslation(['sessions', 'common'])
  const theme = useTheme()
  const styles = makeStyles(theme)
  const reduceMotion = useReduceMotion()
  const directionStyle = useDirectionStyle()
  const { direction } = useAppDirection()
  const copyStyle = textDirectionStyle(direction)
  const win = useWindowDimensions()
  const [popoverHeight, setPopoverHeight] = useState(0)
  const popover = Platform.OS === 'web' && anchor ? anchor : null

  const renderItems = () =>
    items.map((item) => {
      const color = item.destructive ? theme.status.failed : theme.text.primary
      return (
        <React.Fragment key={item.key}>
          {item.endSection ? <Text style={[styles.section, copyStyle]}>{t('endSession.section')}</Text> : null}
          {item.dividerBefore ? <View style={styles.divider} /> : null}
          <Pressable
            testID={item.testID}
            onPress={() => {
              onClose()
              item.onPress()
            }}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            accessibilityHint={item.hint}
            style={({ pressed }) => [styles.item, { opacity: pressed ? 0.6 : 1 }]}
          >
            <item.icon size={20} color={item.destructive ? color : theme.text.secondary} />
            <View style={styles.itemCopy}>
              <Text style={[styles.itemLabel, { color }, copyStyle]}>{item.label}</Text>
              {item.hint ? <Text style={[styles.itemHint, copyStyle]}>{item.hint}</Text> : null}
            </View>
          </Pressable>
        </React.Fragment>
      )
    })

  if (popover) {
    const width = Math.min(POPOVER_WIDTH, win.width - 2 * POPOVER_MARGIN)
    const left = Math.max(POPOVER_MARGIN, Math.min(popover.x + popover.width - width, win.width - width - POPOVER_MARGIN))
    const below = popover.y + popover.height + POPOVER_GAP
    // Flip above the button when the menu would run off the bottom of the window.
    const top = below + popoverHeight > win.height - POPOVER_MARGIN
      ? Math.max(POPOVER_MARGIN, popover.y - POPOVER_GAP - popoverHeight)
      : below
    return (
      <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
        <View style={[styles.popoverRoot, directionStyle]}>
          <Pressable style={styles.popoverBackdrop} onPress={onClose} accessibilityLabel={t('common:button.cancel')} />
          <View
            style={[styles.popover, { top, left, width, opacity: popoverHeight ? 1 : 0 }]}
            onLayout={(e) => setPopoverHeight(e.nativeEvent.layout.height)}
            testID="session-action-popover"
          >
            {renderItems()}
          </View>
        </View>
      </Modal>
    )
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduceMotion ? 'none' : 'slide'}
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[styles.overlay, directionStyle]}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel={t('common:button.cancel')} />
        <View style={styles.sheet} accessibilityViewIsModal testID="session-action-sheet">
          <View style={styles.grabber} />
          <View style={styles.header}>
            <Text style={[styles.title, copyStyle]} numberOfLines={2}>{title}</Text>
            <Text style={[styles.meta, copyStyle]} numberOfLines={1}>{meta}</Text>
          </View>
          {renderItems()}
        </View>
      </View>
    </Modal>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    overlay: {
      flex: 1,
      justifyContent: 'flex-end',
      backgroundColor: 'rgba(0,0,0,0.5)',
    },
    popoverRoot: { flex: 1 },
    popoverBackdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 },
    popover: {
      position: 'absolute',
      backgroundColor: theme.bg.secondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.border,
      paddingVertical: spacing.xs,
    },
    sheet: {
      ...webSheetWidth,
      backgroundColor: theme.bg.card,
      borderTopLeftRadius: radius.lg,
      borderTopRightRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.border,
      paddingTop: spacing.sm,
      paddingBottom: spacing.xxl,
    },
    grabber: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: theme.border,
      marginBottom: spacing.sm,
    },
    header: {
      paddingHorizontal: spacing.lg,
      paddingBottom: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
      gap: 2,
    },
    title: { color: theme.text.primary, fontSize: font.base, fontWeight: '600' },
    meta: { color: theme.text.secondary, fontSize: font.xs },
    section: {
      paddingHorizontal: spacing.lg,
      paddingTop: spacing.md,
      paddingBottom: spacing.xs,
      color: theme.text.secondary,
      fontSize: font.xs,
      fontWeight: '600',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
    },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.border,
      marginHorizontal: spacing.lg,
      marginVertical: spacing.xs,
    },
    item: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.md,
      minHeight: 48,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.sm,
    },
    itemCopy: { flex: 1, gap: 1 },
    itemLabel: { fontSize: font.base },
    itemHint: { color: theme.text.secondary, fontSize: font.xs },
  })
}
