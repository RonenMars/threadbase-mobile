import React from 'react'
import { Keyboard, StyleSheet, TouchableOpacity, type StyleProp, type ViewStyle } from 'react-native'
import { useKeyboardState } from 'react-native-keyboard-controller'
import { useTranslation } from 'react-i18next'
import { CaretDown, KeyboardIcon } from 'phosphor-react-native'
import { useTheme } from '@/contexts/ThemeContext'
import { spacing, type Theme } from '@/constants/theme'

interface Props {
  /** Replaces the floating look, for a button that sits in a toolbar. */
  style?: StyleProp<ViewStyle>
}

/**
 * Shown only while the keyboard is open. By default it floats over the bottom of
 * its parent, so put it in the region that ends where the composer starts: there
 * it takes no height and rides the keyboard lift.
 */
export function HideKeyboardButton({ style }: Props) {
  const { t } = useTranslation('common')
  const theme = useTheme()
  const styles = React.useMemo(() => makeStyles(theme), [theme])
  const keyboardOpen = useKeyboardState((state) => state.isVisible)

  if (!keyboardOpen) return null

  return (
    <TouchableOpacity
      testID="hide-keyboard-button"
      accessibilityRole="button"
      accessibilityLabel={t('button.hideKeyboard')}
      style={[styles.button, style ?? styles.floating]}
      onPress={() => Keyboard.dismiss()}
      hitSlop={8}
    >
      <KeyboardIcon size={20} color={theme.text.primary} />
      <CaretDown size={12} weight="bold" color={theme.text.primary} />
    </TouchableOpacity>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    button: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: spacing.xs },
    // `start`, not `left`: the chat's jump-to-latest button floats at `end`, and
    // in a right-to-left language that is the left edge.
    floating: {
      position: 'absolute',
      start: spacing.sm,
      bottom: spacing.sm,
      width: 56,
      height: 36,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.bg.card,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: 0.25,
      shadowRadius: 4,
      elevation: 4,
    },
  })
}
