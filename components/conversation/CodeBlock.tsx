import React from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import * as Haptics from 'expo-haptics'
import { useTranslation } from 'react-i18next'
import { Highlight, themes, type Language } from 'prism-react-renderer'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import { layoutDirectionStyle } from '@/lib/rtl'

/**
 * A fenced code block in the chat view: Prism-highlighted, copyable, pinned LTR.
 *
 * Lifted out of `MessageBubble` so `ChatMarkdown` can render a `code` block
 * through the same component instead of a second implementation — importing it
 * back from `MessageBubble` would be a cycle.
 */

// oneDark's saturated magenta/cyan tokens are tuned for a full editor pane;
// in a narrow chat bubble with tight padding they read as neon. vsDark (VS
// Code Dark+) carries the same intent at lower saturation — the same
// reference point GitHub/Slack/Discord code blocks use. Light themes get its
// light twin so plain tokens never land dark-on-dark.
const CODE_THEMES = { dark: themes.vsDark, light: themes.vsLight }

function useCodeStyles() {
  return useThemedStyles(makeStyles)
}

function DiffLines({ code, selectable }: { code: string; selectable: boolean }) {
  const { styles } = useCodeStyles()
  const lines = code.split('\n')
  return (
    <>
      {lines.map((line, i) => {
        const isAdd = line.startsWith('+')
        const isDel = line.startsWith('-')
        const lineStyle = isAdd ? styles.diffAdd : isDel ? styles.diffDel : undefined
        return (
          <View key={i} style={[styles.codeLine, lineStyle]}>
            <Text style={styles.codeToken} selectable={selectable}>{line.length === 0 ? ' ' : line}</Text>
          </View>
        )
      })}
    </>
  )
}

// Prism tokenization runs synchronously on the JS thread and a large block
// costs tens of ms — memoized so CodeBlock-local state changes (the copied
// flag) and parent re-renders don't re-tokenize the same code.
const HighlightedCode = React.memo(function HighlightedCode({ code, language, selectable }: { code: string; language: Language; selectable: boolean }) {
  const { styles, theme } = useCodeStyles()
  const codeTheme = CODE_THEMES[theme.colorMode]
  return (
    <View style={[styles.codeBody, { backgroundColor: codeTheme.plain.backgroundColor }]}>
      {language === 'diff' ? (
        <DiffLines code={code} selectable={selectable} />
      ) : (
        <Highlight code={code} language={language} theme={codeTheme}>
          {({ tokens, getLineProps, getTokenProps }) => (
            <>
              {tokens.map((line, lineIdx) => {
                const { style: lineStyle } = getLineProps({ line })
                return (
                  <View key={lineIdx} style={[styles.codeLine, lineStyle as object]}>
                    {line.map((token, tokenIdx) => {
                      const { style: tokenStyle, children } = getTokenProps({ token })
                      return (
                        <Text
                          key={tokenIdx}
                          style={[styles.codeToken, tokenStyle as object]}
                          selectable={selectable}
                        >
                          {children}
                        </Text>
                      )
                    })}
                  </View>
                )
              })}
            </>
          )}
        </Highlight>
      )}
    </View>
  )
})

export function CodeBlock({ code, language, selectable = true }: { code: string; language: Language; selectable?: boolean }) {
  const { t } = useTranslation('conversation')
  const { styles } = useCodeStyles()
  const { copied, copy: copyToClipboard } = useCopyToClipboard(1500)
  const copy = async () => {
    if (await copyToClipboard(code)) void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light)
  }

  return (
    <View style={styles.codeBlock} testID="message-code-block">
      <View style={styles.codeHeader}>
        <Text style={styles.codeHeaderText}>{t('message.code')}</Text>
        <TouchableOpacity onPress={copy} style={styles.codeCopyBtn}>
          <Text style={styles.codeCopyText}>
            {copied ? t('action.copiedCode') : t('action.copyCode')}
          </Text>
        </TouchableOpacity>
      </View>
      <HighlightedCode code={code} language={language} selectable={selectable} />
    </View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    codeBlock: {
      ...layoutDirectionStyle('ltr'),
      backgroundColor: theme.bg.primary,
      borderRadius: radius.sm,
      overflow: 'hidden',
      marginVertical: spacing.xs,
    },
    codeHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      backgroundColor: theme.bg.secondary,
    },
    codeHeaderText: {
      color: theme.text.secondary,
      fontSize: font.xs,
      fontWeight: '600',
    },
    codeCopyBtn: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: spacing.sm,
    },
    codeCopyText: {
      color: theme.text.accent,
      fontSize: font.xs,
      fontWeight: '600',
    },
    codeBody: {
      paddingHorizontal: spacing.sm,
      paddingVertical: 6,
    },
    codeLine: {
      flexDirection: 'row',
      flexWrap: 'wrap',
    },
    codeToken: {
      fontFamily: 'monospace',
      fontSize: font.sm,
      fontWeight: '600',
      color: theme.text.primary,
    },
    diffAdd: {
      backgroundColor: `${theme.text.success}2e`,
    },
    diffDel: {
      backgroundColor: `${theme.text.danger}2e`,
    },
  })
}
