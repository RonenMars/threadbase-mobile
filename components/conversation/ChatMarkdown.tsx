import React, { useRef } from 'react'
import { Linking, StyleSheet, Text, View, type TextProps } from 'react-native'
import { HighlightText, type HighlightLayoutHandle, type MatchLayout } from 'one-more-highlight/native'
import { font, spacing, type Theme } from '@/constants/theme'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import { layoutDirectionStyle, messageLineDirection, textDirectionStyle, type Direction, type RtlStyleKit } from '@/lib/rtl'
import { useSettingsStore } from '@/stores/settings'
import { isOpenableLinkUrl } from '@/lib/isOpenableLinkUrl'
import { blockSource, spanSource, type InlineSpan, type MarkdownBlock } from '@/lib/markdown'
import { CodeBlock } from '@/components/conversation/CodeBlock'
import { MarkdownTable } from '@/components/conversation/MarkdownTable'
import type { MatchAnchor } from '@/components/conversation/matchAnchor'

/**
 * Parsed markdown drawn as chat prose: themed, proportional, RTL-aware. The
 * terminal view renders the same blocks in its own idiom — see
 * docs/design/markdown-rendering.md for why the parse is shared and the render
 * is not.
 *
 * ## How this coexists with search
 *
 * The search target is resolved server-side against the raw JSONL
 * (`app/conversation/[id].tsx:176-182`), so the client has to be able to show
 * any match the server anchored to, and the anchored row additionally has to
 * report where that match sits so the screen can scroll to it.
 *
 * Nesting `HighlightText` inside a styled span would break both halves: on iOS
 * a nested `<Text>` is not its own native view, so `measureLayout` against the
 * row has nothing dependable to measure.
 *
 * So: **a line containing the needle renders as a root `HighlightText`, exactly
 * as the pre-markdown code did; every other line renders as markdown.** One
 * rule, no branching on whether this row is the anchor, and the measurement
 * path is byte-identical to the one it replaces. The cost is that a matched
 * line loses its bold for as long as a search is running, which is a fair trade
 * for never hiding a match.
 *
 * A needle is looked for in the line's rendered text first and its source
 * second, so searching for `blocks.ts` finds it inside `**blocks.ts**` (the
 * markers are gone from the rendered text) and searching for the literal
 * `**blocks.ts**` finds it too (the source still has them).
 */

interface Props {
  blocks: MarkdownBlock[]
  isUser?: boolean
  /** Already trimmed by the caller; undefined when no search is running. */
  highlight?: string
  matchAnchor?: MatchAnchor
  activeMatch?: boolean
  /** Off inside a long-press menu, where native selection would steal the gesture. */
  selectable?: boolean
}

function contains(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase())
}

type SpanBlock = Extract<MarkdownBlock, { spans: InlineSpan[] }>

/** A block drawn as one run of inline spans — everything but a fence, a rule and a table. */
function hasSpans(block: MarkdownBlock): block is SpanBlock {
  return 'spans' in block
}

/** The text a block renders to, markers removed. Empty for a rule or a fence. */
function renderedText(block: SpanBlock): string {
  return block.spans.map((s) => s.text).join('')
}

/**
 * The text to highlight for a block, or null when the needle is not in it.
 * Rendered text wins so the common case keeps the markers out of the way.
 *
 * The fallback is the block's *inline* source, not `blockSource` — a list
 * item's bullet and a heading's hashes are drawn by this component, so
 * including them in the fallback text renders each one twice.
 */
function matchTextFor(block: MarkdownBlock, needle: string): string | null {
  // A table has no single run of text to highlight, so while a search is running
  // a matching one drops to its plain source, pipes included — the same trade a
  // matched line makes by losing its bold. That keeps the match visible and lets
  // the row report where it sits.
  if (block.kind === 'table') return contains(block.source, needle) ? block.source : null
  if (!hasSpans(block)) return null
  const rendered = renderedText(block)
  if (contains(rendered, needle)) return rendered
  const source = block.spans.map(spanSource).join('')
  return contains(source, needle) ? source : null
}

// In a user bubble the fill is theme.text.accent, so the accent colour that
// marks code and links elsewhere would draw them invisible.
function Spans({ spans, styles, isUser }: { spans: InlineSpan[]; styles: ReturnType<typeof makeStyles>; isUser?: boolean }) {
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
            return <Text key={i} style={[styles.inlineCode, isUser && styles.onAccentSpan]}>{span.text}</Text>
          case 'strike':
            return <Text key={i} style={styles.strike}>{span.text}</Text>
          // Pressable only through the http(s) gate: any other scheme in
          // agent output (tel:, app deep links) must not be one tap away.
          case 'link':
            return (
              <Text
                key={i}
                style={[styles.link, span.within && styles[span.within], isUser && styles.onAccentSpan]}
                onPress={() => {
                  if (isOpenableLinkUrl(span.href)) void Linking.openURL(span.href)
                }}
              >
                {span.text}
              </Text>
            )
        }
      })}
    </>
  )
}

export function ChatMarkdown({ blocks, isUser, highlight, matchAnchor, activeMatch, selectable = true }: Props) {
  const { styles, theme, rtl } = useThemedStyles(makeStyles)
  const messageDirection = useSettingsStore((st) => st.messageDirection)
  // 'app' is what makeStyles already applies, so only the other modes add a per-line override.
  const lineDirection = (block: MarkdownBlock): Direction | null =>
    messageDirection === 'app' ? null : messageLineDirection(messageDirection, rtl.direction, hasSpans(block) ? renderedText(block) : blockSource(block))
  const textRef = useRef<HighlightLayoutHandle>(null)
  const needle = highlight && highlight.length > 0 ? highlight : undefined

  const baseStyle = isUser ? [styles.text, { color: theme.text.onAccent }] : styles.text

  // The first block carrying the needle owns the anchor report. Computed up
  // front so the render pass can compare indices instead of tracking state.
  let anchorIndex = -1
  if (needle) {
    anchorIndex = blocks.findIndex((b) => matchTextFor(b, needle) !== null)
  }

  const reportMatchLayout = matchAnchor
    ? (matches: readonly MatchLayout[]) => {
        const first = matches[0]
        if (!first || !textRef.current) return
        void textRef.current
          .measureMatch(first.matchIndex, matchAnchor.rowRef)
          .then((m) => { if (m) matchAnchor.onLayout(m.y) })
      }
    : undefined

  const renderLine = (
    block: MarkdownBlock,
    index: number,
    extraStyle?: TextProps['style'],
  ) => {
    const dir = lineDirection(block)
    const style = [baseStyle, extraStyle, dir && textDirectionStyle(dir)]
    const match = needle ? matchTextFor(block, needle) : null
    if (match !== null) {
      const isAnchor = index === anchorIndex
      return (
        <HighlightText
          layoutRef={isAnchor ? textRef : undefined}
          text={match}
          searchWords={[needle as string]}
          highlightStyle={activeMatch ? styles.match : styles.matchInactive}
          style={style}
          textProps={{ selectable }}
          onMatchesLayout={isAnchor ? reportMatchLayout : undefined}
        />
      )
    }
    return (
      <Text style={style} selectable={selectable}>
        <Spans spans={hasSpans(block) ? block.spans : []} styles={styles} isUser={isUser} />
      </Text>
    )
  }

  return (
    <View style={styles.container} testID="chat-markdown">
      {blocks.map((block, i) => {
        switch (block.kind) {
          case 'code':
            return <CodeBlock key={i} code={block.code} language={block.language} selectable={selectable} />

          case 'rule':
            return <View key={i} style={styles.rule} />

          case 'table':
            // Matched, it renders as the plain source line; otherwise as a grid.
            if (needle && matchTextFor(block, needle) !== null) {
              return <View key={i}>{renderLine(block, i)}</View>
            }
            return (
              <MarkdownTable
                key={i}
                align={block.align}
                header={block.header}
                rows={block.rows}
                renderSpans={(spans) => <Spans spans={spans} styles={styles} isUser={isUser} />}
                textStyle={baseStyle}
                isUser={isUser}
              />
            )

          case 'heading':
            return (
              <View key={i} style={i === 0 ? undefined : styles.headingLead}>
                {renderLine(block, i, headingStyleFor(block.level, styles))}
              </View>
            )

          case 'quote':
            return (
              <View key={i} style={[styles.quoteRow, rowDirection(lineDirection(block))]}>
                <View style={[styles.quoteRule, isUser && styles.quoteRuleUser]} />
                <View testID="quote-body" style={styles.quoteBody}>
                  {renderLine(block, i, isUser ? styles.quoteTextUser : styles.quoteText)}
                </View>
              </View>
            )

          case 'listItem':
            return (
              <View key={i} style={[styles.itemRow, { paddingStart: block.depth * spacing.md }, rowDirection(lineDirection(block))]}>
                <Text style={[baseStyle, styles.marker, isUser && { color: theme.text.onAccent }]}>
                  {block.marker}
                </Text>
                <View style={styles.itemBody}>{renderLine(block, i)}</View>
              </View>
            )

          case 'paragraph':
            // The parser drops blank lines, so consecutive paragraphs are the
            // only surviving trace of one — without the lead they read as
            // wrapped lines of a single paragraph.
            return (
              <View key={i} style={i === 0 ? undefined : styles.paragraphLead}>
                {renderLine(block, i)}
              </View>
            )
        }
      })}
    </View>
  )
}

function rowDirection(dir: Direction | null) {
  return dir ? layoutDirectionStyle(dir) : null
}

function headingStyleFor(level: number, styles: ReturnType<typeof makeStyles>) {
  if (level === 1) return styles.h1
  if (level === 2) return styles.h2
  return styles.h3
}

function makeStyles(theme: Theme, rtl: RtlStyleKit) {
  return StyleSheet.create({
    container: {
      gap: 2,
    },
    text: {
      color: theme.text.primary,
      fontSize: font.base,
      lineHeight: 22,
      ...rtl.copy,
    },
    strong: {
      fontWeight: '700',
    },
    em: {
      fontStyle: 'italic',
    },
    strike: {
      textDecorationLine: 'line-through',
      color: theme.text.secondary,
    },
    inlineCode: {
      fontFamily: 'monospace',
      fontSize: font.sm,
      color: theme.text.accent,
    },
    link: {
      color: theme.text.accent,
      textDecorationLine: 'underline',
    },
    onAccentSpan: {
      color: theme.text.onAccent,
      backgroundColor: `${theme.text.onAccent}26`,
    },
    // Chat is proportional and keeps no fixed row rhythm, so headings may grow
    // here where the terminal's may not. Kept modest all the same: taller rows
    // widen the spread FlashList averages per item type.
    h1: {
      fontSize: font.xl,
      lineHeight: 26,
      fontWeight: '700',
    },
    h2: {
      fontSize: font.lg,
      lineHeight: 23,
      fontWeight: '700',
    },
    h3: {
      fontSize: font.base,
      fontWeight: '700',
    },
    headingLead: {
      marginTop: spacing.sm,
    },
    paragraphLead: {
      marginTop: spacing.xs,
    },
    itemRow: {
      flexDirection: 'row',
    },
    marker: {
      flexShrink: 0,
      minWidth: 16,
      paddingEnd: spacing.xs,
      color: theme.text.secondary,
    },
    // Not flex: 1 — a basis of 0 adds nothing to a shrink-wrapped bubble's
    // width, so a reply that is only a list collapses to one character per line.
    itemBody: {
      flexGrow: 0,
      flexShrink: 1,
      flexBasis: 'auto',
    },
    quoteRow: {
      flexDirection: 'row',
      gap: spacing.sm,
      paddingVertical: 2,
    },
    quoteRule: {
      width: 2,
      backgroundColor: theme.border,
      borderRadius: 1,
    },
    // Not flex: 1, for the same reason as itemBody: a zero basis collapses the
    // quote (and the text under it) to a sliver inside a shrink-wrapped bubble.
    quoteBody: {
      flexGrow: 0,
      flexShrink: 1,
      flexBasis: 'auto',
    },
    quoteRuleUser: {
      backgroundColor: theme.text.onAccent,
      opacity: 0.6,
    },
    quoteText: {
      color: theme.text.secondary,
    },
    quoteTextUser: {
      color: theme.text.onAccent,
      opacity: 0.8,
    },
    rule: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.border,
      marginVertical: spacing.sm,
    },
    match: {
      backgroundColor: theme.text.highlight,
      color: theme.text.onHighlight,
      borderRadius: 3,
    },
    matchInactive: {
      backgroundColor: `${theme.text.highlight}59`,
      borderRadius: 3,
    },
  })
}
