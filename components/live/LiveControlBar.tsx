import React, { useState } from 'react'
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { type Theme, font, spacing } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { MIN_TOUCH_TARGET } from '@/constants/a11y'
import type { LiveKey } from '@/lib/liveControl'

interface Props {
  keys: LiveKey[]
  busy?: boolean
  /** Resolves true when the server accepted the text; the field clears only then. */
  onSendText: (text: string) => Promise<boolean>
  onKey: (key: LiveKey) => void
}

// The order keys appear in; Enter is drawn on its own, after the text field.
const KEY_ROW: readonly LiveKey[] = ['escape', 'tab', 'shift_tab', 'left', 'up', 'down', 'right', 'backspace', 'interrupt']

function keyLabel(key: LiveKey, t: TFunction<'terminal'>): string {
  switch (key) {
    case 'enter':
      return t('liveControl.key.enter')
    case 'escape':
      return t('rawKeyboard.escape')
    case 'tab':
      return t('rawKeyboard.tab')
    case 'shift_tab':
      return t('rawKeyboard.shiftTab')
    case 'backspace':
      return t('liveControl.key.backspace')
    case 'interrupt':
      return t('liveControl.key.interrupt')
    // Arrow glyphs are the key itself, not copy to translate.
    case 'left':
      // eslint-disable-next-line i18next/no-literal-string
      return '←'
    case 'up':
      // eslint-disable-next-line i18next/no-literal-string
      return '↑'
    case 'down':
      // eslint-disable-next-line i18next/no-literal-string
      return '↓'
    case 'right':
      // eslint-disable-next-line i18next/no-literal-string
      return '→'
  }
}

/**
 * Typing into a desktop agent's pane. Text and Enter are deliberately two
 * actions: "Type" puts the text in the agent's input without submitting it,
 * and Enter is a separate hold-to-send key, because an approval prompt that
 * appears in between would read Enter as consent.
 */
export function LiveControlBar({ keys, busy = false, onSendText, onKey }: Props) {
  const { t } = useTranslation(['terminal', 'common'])
  const theme = useTheme()
  const styles = makeStyles(theme)
  const [draft, setDraft] = useState('')
  const allowed = new Set(keys)

  const typeDraft = async () => {
    const text = draft.trim().length > 0 ? draft : ''
    if (!text) return
    if (await onSendText(text)) setDraft('')
  }

  const confirmInterrupt = () => {
    Alert.alert(t('liveControl.interruptTitle'), t('liveControl.interruptBody'), [
      { text: t('common:button.cancel'), style: 'cancel' },
      { text: t('liveControl.key.interrupt'), style: 'destructive', onPress: () => onKey('interrupt') },
    ])
  }

  const keyButton = (key: LiveKey) => (
    <Pressable
      key={key}
      testID={`live-key-${key}`}
      style={[styles.key, busy && styles.disabled]}
      disabled={busy}
      onPress={() => (key === 'interrupt' ? confirmInterrupt() : onKey(key))}
      accessibilityRole="button"
      accessibilityLabel={keyLabel(key, t)}
    >
      <Text style={styles.keyText}>{keyLabel(key, t)}</Text>
    </Pressable>
  )

  return (
    <View style={styles.panel} testID="live-control-bar">
      <View style={styles.inputRow}>
        <TextInput
          testID="live-text-input"
          style={styles.input}
          value={draft}
          onChangeText={(v) => setDraft(v.replace(/[\r\n\t]/g, ' '))}
          placeholder={t('liveControl.textPlaceholder')}
          placeholderTextColor={theme.text.secondary}
          autoCapitalize="none"
          autoCorrect={false}
          editable={!busy}
          maxLength={4000}
        />
        <Pressable
          testID="live-type-button"
          style={[styles.primary, (busy || draft.length === 0) && styles.disabled]}
          disabled={busy || draft.length === 0}
          onPress={() => void typeDraft()}
          accessibilityRole="button"
          accessibilityLabel={t('liveControl.typeLabel')}
        >
          <Text style={styles.primaryText}>{t('liveControl.type')}</Text>
        </Pressable>
      </View>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.keyRow}
        keyboardShouldPersistTaps="always"
      >
        {KEY_ROW.filter((k) => allowed.has(k)).map(keyButton)}
        {allowed.has('enter') ? (
          <Pressable
            testID="live-key-enter"
            style={[styles.enter, busy && styles.disabled]}
            disabled={busy}
            onLongPress={() => onKey('enter')}
            delayLongPress={500}
            accessibilityRole="button"
            accessibilityLabel={t('liveControl.enterLabel')}
            accessibilityHint={t('liveControl.enterHint')}
          >
            <Text style={styles.primaryText}>{t('liveControl.key.holdEnter')}</Text>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    panel: { gap: spacing.sm, paddingTop: spacing.sm, borderTopColor: theme.border, borderTopWidth: StyleSheet.hairlineWidth },
    inputRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
    input: {
      flex: 1,
      minHeight: MIN_TOUCH_TARGET,
      color: theme.text.primary,
      backgroundColor: theme.bg.secondary,
      borderRadius: 8,
      paddingHorizontal: spacing.md,
      fontSize: font.base,
    },
    keyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, paddingEnd: spacing.xs },
    key: { alignItems: 'center', backgroundColor: theme.bg.secondary, borderRadius: 8, justifyContent: 'center', minHeight: MIN_TOUCH_TARGET, minWidth: 48, paddingHorizontal: spacing.sm },
    keyText: { color: theme.text.primary, fontSize: font.base, fontWeight: '600' },
    primary: { alignItems: 'center', backgroundColor: theme.text.accent, borderRadius: 8, justifyContent: 'center', minHeight: MIN_TOUCH_TARGET, paddingHorizontal: spacing.md },
    enter: { alignItems: 'center', backgroundColor: theme.text.accent, borderRadius: 8, justifyContent: 'center', minHeight: MIN_TOUCH_TARGET, paddingHorizontal: spacing.md },
    primaryText: { color: theme.text.onAccent, fontSize: font.sm, fontWeight: '600' },
    disabled: { opacity: 0.45 },
  })
}
