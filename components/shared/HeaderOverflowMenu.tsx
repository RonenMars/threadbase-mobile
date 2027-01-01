import React, { useRef, useState } from 'react'
import { Modal, View, Text, Pressable, Platform, StyleSheet, useWindowDimensions } from 'react-native'
import { DotsThreeVertical, type IconProps } from 'phosphor-react-native'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { textDirectionStyle, useAppDirection, useDirectionStyle } from '@/lib/rtl'
import { useWebFrameInset } from '@/lib/webModal'

export interface HeaderOverflowMenuItem {
  key: string
  label: string
  icon: React.ComponentType<IconProps>
  onPress: () => void
  disabled?: boolean
  destructive?: boolean
  /** Small caps heading drawn above this item, with a divider when it isn't first. */
  sectionLabel?: string
  dividerBefore?: boolean
  testID?: string
}

interface Props {
  items: HeaderOverflowMenuItem[]
  accessibilityLabel?: string
  testID?: string
  /** `above` opens the menu over the trigger, at the start edge — for a trigger at the bottom of the screen. */
  placement?: 'top' | 'above'
  /** Replaces the dots icon, e.g. with a progress spinner. */
  trigger?: React.ReactNode
  disabled?: boolean
  /** Called on the tap, before the menu shows. */
  onOpen?: () => void
}

export function HeaderOverflowMenu({
  items,
  accessibilityLabel = 'More options',
  testID,
  placement = 'top',
  trigger,
  disabled,
  onOpen,
}: Props) {
  const theme = useTheme()
  const directionStyle = useDirectionStyle()
  const { direction } = useAppDirection()
  const copyStyle = textDirectionStyle(direction)
  const styles = makeStyles(theme)
  const frameInset = useWebFrameInset()
  const { height: windowHeight } = useWindowDimensions()
  const [open, setOpen] = useState(false)
  const [triggerTop, setTriggerTop] = useState(0)
  const triggerRef = useRef<React.ComponentRef<typeof View>>(null)
  // Presenting another Modal while this one is still sliding out is silently dropped
  // on iOS, so an item's action waits for onDismiss there.
  const pendingAction = useRef<(() => void) | null>(null)

  const openMenu = () => {
    onOpen?.()
    // The keyboard can be up behind a bottom trigger, so anchor to where it really is.
    if (placement === 'above' && triggerRef.current?.measureInWindow) {
      triggerRef.current.measureInWindow((_x, y) => {
        setTriggerTop(y)
        setOpen(true)
      })
      return
    }
    setOpen(true)
  }

  return (
    <>
      <Pressable
        ref={triggerRef}
        onPress={openMenu}
        disabled={disabled}
        hitSlop={8}
        accessibilityLabel={accessibilityLabel}
        testID={testID}
        style={({ pressed }) => ({ opacity: disabled ? 0.4 : pressed ? 0.5 : 1 })}
      >
        {trigger ?? <DotsThreeVertical size={22} color={theme.text.secondary} />}
      </Pressable>
      <Modal
        testID={testID ? `${testID}-modal` : undefined}
        visible={open}
        transparent
        animationType="fade"
        onRequestClose={() => setOpen(false)}
        onDismiss={() => {
          const action = pendingAction.current
          pendingAction.current = null
          action?.()
        }}
      >
        <Pressable
          style={[styles.backdrop, frameInset, directionStyle, placement === 'above' && styles.backdropAbove]}
          onPress={() => setOpen(false)}
        >
          <View
            style={[
              styles.menu,
              placement === 'above' && {
                marginTop: 0,
                marginEnd: 0,
                marginStart: spacing.sm,
                marginBottom: windowHeight - triggerTop + spacing.xs,
              },
            ]}
          >
            {items.map((item, index) => (
              <React.Fragment key={item.key}>
                {item.dividerBefore || (item.sectionLabel && index > 0) ? <View style={styles.divider} /> : null}
                {item.sectionLabel ? <Text style={[styles.section, copyStyle]}>{item.sectionLabel}</Text> : null}
                <Pressable
                  testID={item.testID}
                  disabled={item.disabled}
                  onPress={() => {
                    setOpen(false)
                    if (placement === 'above' && Platform.OS === 'ios') pendingAction.current = item.onPress
                    else item.onPress()
                  }}
                  style={({ pressed }) => [
                    styles.item,
                    { opacity: item.disabled ? 0.4 : pressed ? 0.6 : 1 },
                  ]}
                >
                  <item.icon size={20} color={item.destructive ? theme.status.failed : theme.text.secondary} />
                  <Text style={[styles.itemText, item.destructive && { color: theme.status.failed }, copyStyle]}>
                    {item.label}
                  </Text>
                </Pressable>
              </React.Fragment>
            ))}
          </View>
        </Pressable>
      </Modal>
    </>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.15)',
      alignItems: 'flex-end',
    },
    backdropAbove: { alignItems: 'flex-start', justifyContent: 'flex-end' },
    menu: {
      marginTop: 52,
      marginEnd: spacing.sm,
      backgroundColor: theme.bg.secondary,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.border,
      minWidth: 180,
      paddingVertical: spacing.xs,
    },
    item: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    itemText: { color: theme.text.primary, fontSize: font.sm },
    divider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.border,
      marginVertical: spacing.xs,
    },
    section: {
      paddingHorizontal: spacing.md,
      paddingTop: spacing.xs,
      paddingBottom: 2,
      color: theme.text.secondary,
      fontSize: font.xs,
      fontWeight: '600',
      letterSpacing: 0.6,
      textTransform: 'uppercase',
    },
  })
}
