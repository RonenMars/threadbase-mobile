import React, { useMemo } from 'react'
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { useTranslation } from 'react-i18next'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { useReduceMotion } from '@/hooks/useAccessibilitySettings'
import { alertAppearance } from '@/lib/alertAppearance'
import { getAlertLevelLabel } from '@/lib/alertLabels'
import { blockTextDirectionStyle, useAppDirection, useDirectionStyle } from '@/lib/rtl'
import type { AlertLevel } from '@/types/alerts'
import { webModalWidth } from '@/lib/webModal'
import { DialogAction, type DialogActionProps } from './DialogAction'

export type DialogProps = {
  inline?: boolean
  visible: boolean
  title: string
  message?: string
  children?: React.ReactNode
  actions?: readonly DialogActionProps[]
  onRequestClose: () => void
  onDismiss?: () => void
  testID?: string
  dismissable?: boolean
  busy?: boolean
  level?: AlertLevel
  /** One full-width button per row, for choices whose labels don't fit side by side. */
  stacked?: boolean
}

export function Dialog({
  inline = false,
  visible,
  title,
  message,
  children,
  actions = [],
  onRequestClose,
  onDismiss,
  testID = 'dialog',
  dismissable = true,
  busy = false,
  level,
  stacked = false,
}: DialogProps) {
  const { t } = useTranslation('common')
  const theme = useTheme()
  const styles = useMemo(() => makeStyles(theme), [theme])
  const reduceMotion = useReduceMotion()
  const directionStyle = useDirectionStyle()
  const { direction } = useAppDirection()
  const copyStyle = blockTextDirectionStyle(direction)
  const appearance = level ? alertAppearance(level, theme) : undefined
  const Icon = appearance?.Icon
  const accessibilityLabel = level ? `${getAlertLevelLabel(level, t)}. ${title}` : title

  const content = (
    <View style={[styles.overlay, directionStyle]}>
      <View
        style={styles.card}
        accessibilityRole="alert"
        accessibilityViewIsModal
        accessibilityLabel={accessibilityLabel}
        accessibilityLiveRegion="assertive"
        testID={testID}
      >
        <View style={styles.header}>
          {Icon && appearance ? <Icon size={20} color={appearance.accent} weight={appearance.iconWeight} /> : null}
          <Text style={[styles.title, copyStyle]}>{title}</Text>
        </View>
        {busy ? (
          <View style={styles.busyRow}>
            <ActivityIndicator color={theme.text.accent} />
            {message ? <Text style={[styles.message, copyStyle]}>{message}</Text> : null}
          </View>
        ) : (
          <>
            {message ? <Text style={[styles.message, copyStyle]}>{message}</Text> : null}
            {children}
          </>
        )}
        {!busy && actions.length > 0 ? (
          <View style={[styles.actions, stacked && styles.actionsStacked]}>
            {actions.map(action => (
              <DialogAction key={action.testID ?? action.label} {...action} />
            ))}
          </View>
        ) : null}
      </View>
      {dismissable ? (
        <Pressable
          style={StyleSheet.absoluteFill}
          tabIndex={actions.length ? -1 : 0}
          onPress={onRequestClose}
          accessibilityLabel={t('button.cancel')}
        />
      ) : null}
    </View>
  )
  if (inline) return visible ? content : null
  return (
    <Modal
      visible={visible}
      transparent
      animationType={reduceMotion ? 'none' : 'fade'}
      statusBarTranslucent
      onRequestClose={dismissable ? onRequestClose : () => {}}
      onDismiss={onDismiss}
    >
      {content}
    </Modal>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    overlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.6)',
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: spacing.xl,
    },
    card: {
      ...webModalWidth,
      zIndex: 1,
      width: '100%',
      backgroundColor: theme.bg.card,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.border,
      padding: spacing.xl,
      gap: spacing.md,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    title: {
      flex: 1,
      color: theme.text.primary,
      fontSize: font.lg,
      fontWeight: '600',
    },
    message: {
      flexShrink: 1,
      color: theme.text.secondary,
      fontSize: font.sm,
      lineHeight: 20,
    },
    busyRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    actions: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.sm,
      marginTop: spacing.xs,
    },
    actionsStacked: {
      flexDirection: 'column',
      flexWrap: 'nowrap',
      alignItems: 'stretch',
    },
  })
}
