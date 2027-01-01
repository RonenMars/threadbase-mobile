import React from 'react'
import { Keyboard, StyleSheet, TouchableOpacity, type StyleProp, type ViewStyle } from 'react-native'
import { useKeyboardState } from 'react-native-keyboard-controller'
import Svg, { Path } from 'react-native-svg'
import { useTranslation } from 'react-i18next'
import type { IconProps } from 'phosphor-react-native'
import { useTheme } from '@/contexts/ThemeContext'

/** Drawn here because Phosphor has no keyboard with a down arrow, and Metro has no SVG transformer. */
export function HideKeyboardIcon({ size = 24, color }: IconProps) {
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <Path d="M7 18H5a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-2" />
      <Path d="M5.5 7.75h1 M9.5 7.75h1 M13.5 7.75h1 M17.5 7.75h1 M6.5 11.25h1.5 M11 11.25h2 M16 11.25h1.5" />
      <Path d="M12 14.5v6.25 M8.75 17.5 12 20.75l3.25-3.25" strokeWidth={2} />
    </Svg>
  )
}

/** For an input bar without a more menu. Shown only while the keyboard is open. */
export function HideKeyboardButton({ style }: { style?: StyleProp<ViewStyle> }) {
  const { t } = useTranslation('common')
  const theme = useTheme()
  const keyboardOpen = useKeyboardState((state) => state.isVisible)

  if (!keyboardOpen) return null

  return (
    <TouchableOpacity
      testID="hide-keyboard-button"
      accessibilityRole="button"
      accessibilityLabel={t('button.hideKeyboard')}
      style={style ?? styles.button}
      onPress={() => Keyboard.dismiss()}
      hitSlop={8}
    >
      <HideKeyboardIcon size={24} color={theme.text.primary} />
    </TouchableOpacity>
  )
}

const styles = StyleSheet.create({
  button: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
})
