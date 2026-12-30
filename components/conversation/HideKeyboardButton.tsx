import React from 'react'
import { Keyboard, StyleSheet, TouchableOpacity, View } from 'react-native'
import { useTranslation } from 'react-i18next'
import { CaretDown, KeyboardIcon } from 'phosphor-react-native'
import { useTheme } from '@/contexts/ThemeContext'
import { spacing, type Theme } from '@/constants/theme'
import { layoutDirectionStyle } from '@/lib/rtl'

/** Sits above a chat input, on the left in every language. Always shown, so it never moves the input. */
export function HideKeyboardButton() {
  const { t } = useTranslation('common')
  const theme = useTheme()
  const styles = React.useMemo(() => makeStyles(theme), [theme])

  return (
    <View style={styles.row}>
      <TouchableOpacity
        testID="hide-keyboard-button"
        accessibilityRole="button"
        accessibilityLabel={t('button.hideKeyboard')}
        style={styles.button}
        onPress={() => Keyboard.dismiss()}
        hitSlop={8}
      >
        <KeyboardIcon size={20} color={theme.text.primary} />
        <CaretDown size={12} weight="bold" color={theme.text.primary} />
      </TouchableOpacity>
    </View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    row: { flexDirection: 'row', ...layoutDirectionStyle('ltr') },
    button: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.xs,
      width: 52,
      height: 30,
      borderRadius: 10,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.bg.card,
    },
  })
}
