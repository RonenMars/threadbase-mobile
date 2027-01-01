import React, { memo } from 'react'
import { StyleSheet, Text, View, type TextProps } from 'react-native'
import { MAX_FONT_SIZE_MULTIPLIER_MONO } from '@/constants/a11y'
import { ANSI_PALETTE, type Theme } from '@/constants/theme'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import { ltrContentStyle, layoutDirectionStyle } from '@/lib/rtl'
import type { InlineSpan, MarkdownBlock } from '@/lib/markdown'

/**
 * Parsed markdown drawn in the terminal view's own idiom: monospace, LTR, the
 * `TerminalOutput` theme colours. The chat view gets its own renderer over the same
 * blocks — see docs/design/markdown-rendering.md for why the parse is shared
 * and the render is not.
 *
 * Headings change weight and color, never `fontSize`: a taller row breaks the
 * 18pt rhythm the PTY rows below it keep, and poisons FlashList's per-type
 * height average.
 */

function Spans({ spans }: { spans: InlineSpan[] }) {
  const { styles } = useThemedStyles(makeStyles)
  return (
    <>
      {spans.map((span, i) => {
        switch (span.kind) {
          // A bare string, not a nested `<Text>`: plain prose is the common
          // case and the wrapper added a node that carried no style of its own,
          // which also moved the styled node out from under anything querying
          // the rendered text.
          case 'text':
            return span.text
          case 'strong':
            return <Text key={i} style={styles.strong}>{span.text}</Text>
          case 'em':
            return <Text key={i} style={styles.em}>{span.text}</Text>
          case 'code':
            return <Text key={i} style={styles.inlineCode}>{span.text}</Text>
          case 'strike':
            return <Text key={i} style={styles.strike}>{span.text}</Text>
          // Styled but not pressable. Opening an agent-supplied URL from a
          // terminal row is its own decision, not a side effect of rendering.
          case 'link':
            return <Text key={i} style={[styles.link, span.within && styles[span.within]]}>{span.text}</Text>
        }
      })}
    </>
  )
}

function Line({ spans, style }: { spans: InlineSpan[]; style?: TextProps['style'] }) {
  const { styles } = useThemedStyles(makeStyles)
  return (
    <Text
      style={style ? [styles.text, style] : styles.text}
      selectable
      maxFontSizeMultiplier={MAX_FONT_SIZE_MULTIPLIER_MONO}
    >
      <Spans spans={spans} />
    </Text>
  )
}

function Block({ block, first }: { block: MarkdownBlock; first: boolean }) {
  const { styles } = useThemedStyles(makeStyles)
  switch (block.kind) {
    case 'paragraph':
      // The parser drops blank lines, so "two paragraphs in a row" is the only
      // surviving trace of an author's blank line. Without the extra lead they
      // render at the same 2pt gap as wrapped lines inside one paragraph, and
      // the break the agent wrote disappears.
      return <Line spans={block.spans} style={first ? undefined : styles.paragraphLead} />

    case 'heading':
      return <Line spans={block.spans} style={block.level <= 2 ? styles.headingMajor : styles.headingMinor} />

    case 'quote':
      return (
        <View style={styles.quoteRow}>
          <View style={styles.quoteRule} />
          <View style={styles.quoteBody}>
            <Line spans={block.spans} style={styles.dim} />
          </View>
        </View>
      )

    case 'listItem':
      return (
        <View style={[styles.itemRow, { paddingStart: block.depth * 12 }]}>
          <Text
            style={[styles.text, styles.marker]}
            maxFontSizeMultiplier={MAX_FONT_SIZE_MULTIPLIER_MONO}
          >
            {block.marker}
          </Text>
          <View style={styles.itemBody}>
            <Line spans={block.spans} />
          </View>
        </View>
      )

    case 'rule':
      return <View style={styles.rule} />

    // The terminal view has no table layout: the source, pipes and all, is the
    // most faithful thing a fixed-width row rhythm can show.
    case 'table':
      return (
        <Text
          style={styles.text}
          selectable
          maxFontSizeMultiplier={MAX_FONT_SIZE_MULTIPLIER_MONO}
        >
          {block.source}
        </Text>
      )

    case 'code':
      // No Prism here. The terminal is already monospace, and tokenizing is
      // tens of ms on the JS thread per block (see MessageBubble's memo note) —
      // too much for a list that re-binds cells while a turn streams.
      return (
        <View style={styles.codeBlock}>
          <Text
            style={[styles.text, styles.codeBody]}
            selectable
            maxFontSizeMultiplier={MAX_FONT_SIZE_MULTIPLIER_MONO}
          >
            {block.code}
          </Text>
        </View>
      )
  }
}

export const TerminalMarkdown = memo(function TerminalMarkdown({
  blocks,
}: {
  blocks: MarkdownBlock[]
}) {
  const { styles } = useThemedStyles(makeStyles)
  return (
    <View style={styles.container} testID="terminal-markdown">
      {blocks.map((block, i) => (
        <Block key={i} block={block} first={i === 0} />
      ))}
    </View>
  )
})

function makeStyles(theme: Theme) {
  const ansi = ANSI_PALETTE[theme.colorMode]
  return StyleSheet.create({
    container: {
      ...layoutDirectionStyle('ltr'),
      gap: 2,
    },
    text: {
      ...ltrContentStyle,
      color: theme.text.primary,
      fontSize: 12,
      fontFamily: 'monospace',
      lineHeight: 18,
    },
    strong: {
      fontWeight: '700',
      color: theme.text.primary,
    },
    em: {
      fontStyle: 'italic',
    },
    strike: {
      textDecorationLine: 'line-through',
      color: theme.text.secondary,
    },
    inlineCode: {
      color: ansi[12],
    },
    link: {
      color: theme.text.accent,
      textDecorationLine: 'underline',
    },
    dim: {
      color: theme.text.secondary,
    },
    paragraphLead: {
      marginTop: 5,
    },
    // Weight and color only — see the component note on why not fontSize.
    headingMajor: {
      color: theme.text.primary,
      fontWeight: '700',
    },
    headingMinor: {
      color: ansi[13],
      fontWeight: '600',
    },
    itemRow: {
      flexDirection: 'row',
    },
    // `minWidth`, not `width`: a bullet sits in a 14pt column so nesting lines up,
    // but an ordinal has to be free to size to its own content. `1.` is ~14.4pt at
    // 12pt monospace, so a fixed 14 wrapped the dot onto its own line, and `10.`
    // would have wrapped further.
    marker: {
      flexShrink: 0,
      minWidth: 14,
      paddingEnd: 4,
      color: theme.text.secondary,
    },
    itemBody: {
      flex: 1,
    },
    quoteRow: {
      flexDirection: 'row',
      gap: 8,
      paddingVertical: 1,
    },
    quoteRule: {
      width: 2,
      backgroundColor: theme.border,
      borderRadius: 1,
    },
    quoteBody: {
      flex: 1,
    },
    rule: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.border,
      marginVertical: 5,
    },
    codeBlock: {
      backgroundColor: theme.bg.secondary,
      borderRadius: 4,
      borderWidth: 1,
      borderColor: theme.bg.card,
      paddingHorizontal: 8,
      paddingVertical: 5,
      marginVertical: 2,
    },
    codeBody: {
      color: theme.text.primary,
    },
  })
}
