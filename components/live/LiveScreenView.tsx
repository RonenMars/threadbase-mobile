import React, { useRef } from 'react'
import { ScrollView, type ScrollViewInstance, StyleSheet, Text, View } from 'react-native'
import { useTranslation } from 'react-i18next'
import { type Theme, font, spacing } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'

interface Props {
  /** Pane rows, oldest first; the visible screen is at the bottom. */
  lines: string[]
  truncated?: boolean
}

/**
 * A plain-text snapshot of a desktop agent's tmux pane. The server strips every
 * control byte before sending, so this only ever draws text: no colors, no
 * links, nothing a pane could make the phone act on.
 */
export function LiveScreenView({ lines, truncated = false }: Props) {
  const { t } = useTranslation('terminal')
  const theme = useTheme()
  const styles = makeStyles(theme)
  const scroll = useRef<ScrollViewInstance>(null)

  return (
    <View style={styles.frame} testID="live-screen">
      {truncated ? <Text style={styles.note}>{t('liveControl.screenTruncated')}</Text> : null}
      <ScrollView
        ref={scroll}
        style={styles.scroll}
        contentContainerStyle={styles.content}
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      >
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          <Text style={styles.text} selectable testID="live-screen-text">
            {lines.join('\n')}
          </Text>
        </ScrollView>
      </ScrollView>
    </View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    frame: { flex: 1, backgroundColor: theme.bg.secondary, borderRadius: 8, overflow: 'hidden' },
    scroll: { flex: 1 },
    content: { padding: spacing.sm },
    text: { color: theme.text.primary, fontFamily: 'monospace', fontSize: font.xs, lineHeight: 15 },
    note: { color: theme.text.secondary, fontSize: font.xs, paddingHorizontal: spacing.sm, paddingTop: spacing.xs },
  })
}
