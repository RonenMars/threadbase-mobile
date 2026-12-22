import React, { useMemo } from 'react'
import { StyleSheet, Text, TouchableOpacity } from 'react-native'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { textDirectionStyle, useAppDirection } from '@/lib/rtl'
import type { AlertButtonVariant } from '@/types/alerts'

export type DialogActionProps = {
  label: string
  onPress: () => void
  variant?: AlertButtonVariant
  testID?: string
}

export function DialogAction({ label, onPress, variant = 'primary', testID }: DialogActionProps) {
  const theme = useTheme()
  const styles = useMemo(() => makeStyles(theme), [theme])
  const { direction } = useAppDirection()
  return (
    <TouchableOpacity
      style={[styles.action, styles[variant]]}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      testID={testID}
    >
      <Text style={[styles.actionLabel, variant === 'secondary' && styles.secondaryLabel, textDirectionStyle(direction)]}>
        {label}
      </Text>
    </TouchableOpacity>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    action: {
      flexGrow: 1,
      minHeight: 44,
      minWidth: 120,
      borderRadius: radius.md,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
    },
    primary: {
      backgroundColor: theme.text.accent,
    },
    secondary: {
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: 'transparent',
    },
    destructive: {
      backgroundColor: theme.status.failed,
    },
    actionLabel: {
      fontSize: font.base,
      fontWeight: '700',
      color: theme.text.onAccent,
    },
    secondaryLabel: {
      color: theme.text.primary,
    },
  })
}
