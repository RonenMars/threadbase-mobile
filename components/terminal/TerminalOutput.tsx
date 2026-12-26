import React, { useRef, useCallback, useEffect, memo, useMemo, useState } from 'react'
import {
  Platform,
  Text,
  View,
  TouchableOpacity,
  StyleSheet,
  type LayoutChangeEvent,
  type TextStyle,
  type NativeSyntheticEvent,
  type NativeScrollEvent,
} from 'react-native'
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import { FlashList, type FlashListRef } from '@shopify/flash-list'
import { useTranslation } from 'react-i18next'
import { spacing, type Theme } from '@/constants/theme'
import { MAX_FONT_SIZE_MULTIPLIER_MONO, MIN_TOUCH_TARGET } from '@/constants/a11y'
import { ltrContentStyle, layoutDirectionStyle, type RtlStyleKit } from '@/lib/rtl'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import type { TerminalLine } from '@/hooks/useTerminalStream'
import { isCodexTrustQuitOption, parseQuestionBlock, type QuestionBlock } from '@/utils/parseQuestionBlock'
import type { QuestionPhase } from '@/hooks/useActiveQuestion'
import { collapseWrappedUserLines } from '@/lib/collapseWrappedUserLines'
import { QuestionCard } from '@/components/terminal/QuestionCard'
import { TranscriptRow } from '@/components/terminal/TranscriptRow'
import { TerminalRunSpans } from '@/components/terminal/TerminalRunSpans'
import type { TerminalRun } from '@/services/virtual-terminal'
import { HistoryLoadBoundary } from '@/components/conversation/HistoryLoadBoundary'
import { RenderErrorBoundary } from '@/components/RenderErrorBoundary'
import { messageItemType } from '@/utils/messageItemType'
import {
  CHAT_ANCHOR,
  VIRTUALIZED_LIST_PROPS,
  useVirtualizedMessageList,
  type PageLoader,
} from '@/hooks/useVirtualizedMessageList'
import { stripAnsi } from '@/utils/stripAnsi'
import { useSettingsStore } from '@/stores/settings'
import { CHAT_ABOUT_ANSWER, type Message, type QuestionAnswers } from '@/types/api'
import type { FormResponse } from '@/utils/questionForm'
import type { FormVerdict } from '@/components/terminal/QuestionFormCarousel'

// `[\s\S]` not `.`: the ground-truth text of a multi-line prompt holds newlines.
const USER_PREFIX_RE = /^[❯›>]\s([\s\S]*)$/

// A line is user-owned when it's a `❯|›|> <text>` transcript row AND either the
// streamer confirmed `<text>` as ground truth (userMessageTexts) or the set is
// empty — old streamers send no user_message, so fall back to the heuristic.
function isUserLine(clean: string, userMessageTexts?: Set<string>): boolean {
  const trimmed = clean.trim()
  // A numbered picker row (`> 1. Yes, continue`) shares the `>` prefix with a
  // user transcript line; treating it as user-owned drops it from the scrape
  // window and hides the selected option.
  if (/^[❯›>]\s*\d+\.\s/.test(trimmed)) return false
  const m = trimmed.match(USER_PREFIX_RE)
  if (!m) return false
  if (!userMessageTexts || userMessageTexts.size === 0) return true
  return userMessageTexts.has(m[1].trim())
}

// The PTY hard-wraps at its own width (about 120 columns), so on a wide web pane a fixed 12px font
// leaves its rows in a narrow strip. Scale them so that width spans the pane; never below the base size.
const PTY_COLUMNS = 120
const MONO_ADVANCE = 0.6
const LINE_BASE_FONT = 12
const LINE_MAX_FONT = 18

export function ptyLineFontSize(paneWidth: number): number {
  const fit = (paneWidth - 2 * 8) / (PTY_COLUMNS * MONO_ADVANCE)
  return Math.min(LINE_MAX_FONT, Math.max(LINE_BASE_FONT, Math.floor(fit * 2) / 2))
}

interface LineRowProps {
  line: string
  runs?: readonly TerminalRun[]
  userMessageTexts?: Set<string>
  fontStyle?: TextStyle | null
}

const LineText = memo(function LineText({
  line,
  runs,
  userMessageTexts,
  fontStyle,
}: LineRowProps) {
  const { styles: chrome } = useThemedStyles(makeChromeStyles)
  const clean = stripAnsi(line)
  const userOwned = isUserLine(clean, userMessageTexts)
  return (
    <Text
      style={userOwned ? [styles.lineText, chrome.lineText, styles.lineTextUser, chrome.lineTextUser, fontStyle] : [styles.lineText, chrome.lineText, fontStyle]}
      selectable
      maxFontSizeMultiplier={MAX_FONT_SIZE_MULTIPLIER_MONO}
    >
      {runs ? <TerminalRunSpans runs={runs} /> : clean}
    </Text>
  )
})

const LineRow = memo(function LineRow({ line, runs, userMessageTexts, fontStyle }: LineRowProps) {
  const clean = stripAnsi(line)
  return (
    <RenderErrorBoundary tag="terminal_line" rawFallback={clean}>
      <View
        style={styles.lineRow}
        testID="terminal-line-row"
      >
        <LineText line={line} runs={runs} userMessageTexts={userMessageTexts} fontStyle={fontStyle} />
      </View>
    </RenderErrorBoundary>
  )
})

// One list holds both sources so the reader scrolls one surface: transcript
// messages (finished turns, from the JSONL), then a divider, then the PTY rows
// of the turn in progress. See docs/design/terminal-transcript-scrollback.md.
type Row =
  | { kind: 'message'; message: Message }
  | { kind: 'divider' }
  | { kind: 'line'; line: TerminalLine }

interface Props {
  lines: TerminalLine[]
  /** SGR attribute runs by row text (`VirtualTerminal.getLineStyles()`); a row without an entry renders plain. */
  lineStyles?: ReadonlyMap<string, readonly TerminalRun[]>
  isStreaming: boolean
  /** Finished turns from the conversation transcript, oldest first. Empty when the session has none. */
  transcript?: Message[]
  /** Older transcript pages remain above the first one loaded. */
  hasOlder?: boolean
  isFetchingOlder?: boolean
  /** Fetch the next older transcript page (top-of-list reach). Guarded here, never called directly. */
  onLoadOlder?: PageLoader['fetch']
  /** Ground-truth user-message texts from the stream; empty → heuristic fallback. */
  userMessageTexts?: Set<string>
  onSendInput?: (text: string) => void
  onSendKeys?: (keys: string) => void
  /** Structured question / permission gate from the WS stream (takes precedence over PTY scrape). */
  activeQuestion?: QuestionBlock | null
  /** Answer a structured AskUserQuestion (POST); resolves whether it landed. */
  onAnswer?: (toolUseId: string, answers: QuestionAnswers) => Promise<boolean> | void
  /**
   * "Chat about this" landed: the view takes the question to the composer.
   * Passed only when the server answers Claude's two terminal rows
   * (`questionOther`); without it the card shows neither row.
   */
  onChatAbout?: (question: string) => void
  /** Answer a permission gate by the option's position in the broadcast options array. */
  onAnswerPermission?: (optionIndex: number, text?: string) => void
  /** Provider-neutral prompt card: answers by the option's position, ids are on the block. */
  onAnswerPrompt?: (optionIndex: number) => void
  onAnswerForm?: (responses: FormResponse[]) => void
  formVerdict?: FormVerdict | null
  /** Prompt card's "Type something." / "Chat about this": resolves whether the server took it. */
  onAnswerPromptRow?: (row: { text: string } | { chatAbout: true }) => Promise<boolean>
  /** Lifecycle phase of `activeQuestion` — 'pending' renders it as an inert ghost. */
  answerPhase?: QuestionPhase | null
  /** An answer is in flight; locks the rows so a double-tap cannot send twice. */
  answerBusy?: boolean
  /** Cancel on the structured card; the owning view decides what reaches the PTY. */
  onCancelQuestion?: () => void
  /**
   * Reports whether the card on screen is the PTY scrape rather than a server
   * prompt. The scrape has no phase, so the owning view cannot see it
   * through `answerPhase` and needs this to keep send off while it is up.
   */
  onScrapedCardChange?: (shown: boolean) => void
  /**
   * Resumed sessions start a fresh PTY — prior terminal bytes are gone.
   * When set, show a scrollback-top disclosure linking to the durable conversation.
   */
  onViewResumedConversation?: () => void
  /** Same destination as view, but opens in-chat search with the keyboard up. */
  onSearchResumedConversation?: () => void
  /**
   * Composer is locked while the PTY is still waking. A true→false edge is the
   * resume moment when replay/prompt lines have often already landed on a list
   * that measured empty — kick a re-anchor so they paint without a manual drag.
   */
  disabled?: boolean
  /** Codex directory-trust "No, quit" — the PTY is about to die. */
  onSessionQuit?: () => void
}

export function TerminalOutput({
  lines,
  lineStyles,
  isStreaming: _isStreaming,
  transcript = [],
  hasOlder = false,
  isFetchingOlder = false,
  onLoadOlder,
  userMessageTexts,
  onSendInput,
  onSendKeys,
  activeQuestion,
  onAnswer,
  onChatAbout,
  onAnswerPermission,
  onAnswerPrompt,
  onAnswerForm,
  formVerdict,
  onAnswerPromptRow,
  answerPhase = null,
  answerBusy = false,
  onCancelQuestion,
  onScrapedCardChange,
  onViewResumedConversation,
  onSearchResumedConversation,
  disabled = false,
  onSessionQuit,
}: Props) {
  const { t } = useTranslation('common')
  const { t: tTerminal } = useTranslation('terminal')
  const { styles: chrome } = useThemedStyles(makeChromeStyles)
  // Read once for the list rather than per row: a selector in TranscriptRow
  // would mean one store subscription per visible transcript message.
  const renderMarkdown = useSettingsStore((s) => s.terminalRenderMarkdown)
  const collapsedLines = useMemo(
    () => collapseWrappedUserLines(lines, userMessageTexts),
    [lines, userMessageTexts],
  )
  const rows = useMemo<Row[]>(() => {
    const out: Row[] = transcript.map((message) => ({ kind: 'message', message }))
    if (out.length > 0 && collapsedLines.length > 0) out.push({ kind: 'divider' })
    for (const line of collapsedLines) out.push({ kind: 'line', line })
    return out
  }, [transcript, collapsedLines])
  const listRef = useRef<FlashListRef<Row>>(null)
  // Same guarded loader as the chat lists: a reader bouncing at the top while
  // a page is slow must not cancel and restart it (see the hook).
  const { onStartReached } = useVirtualizedMessageList({
    older: onLoadOlder ? { hasMore: hasOlder, isFetching: isFetchingOlder, fetch: onLoadOlder } : undefined,
  })
  // mVCP handles the "follow" decision itself; we only track scroll position
  // here to drive the jump-to-top / jump-to-bottom pill visibility. Plain
  // useState (not Reanimated shared values) because FlashList v2 calls
  // onScroll via Animated.event listener → useAnimatedScrollHandler's worklet
  // wrapper raises "undefined is not a function" inside RecyclerView.
  const prevScrollYRef = useRef(0)
  const [showJumpButton, setShowJumpButton] = useState(0)
  const [showTopButton, setShowTopButton] = useState(0)
  const showJumpButtonVal = useSharedValue(0)
  const showTopButtonVal = useSharedValue(0)
  // Written in an effect, not the render body: a render-time write makes
  // Reanimated warn on every re-render, i.e. every streamed terminal line.
  useEffect(() => {
    showJumpButtonVal.value = showJumpButton
    showTopButtonVal.value = showTopButton
  }, [showJumpButton, showTopButton, showJumpButtonVal, showTopButtonVal])

  // FlashList v2 draws items only after the first measure cycle. A resumed
  // session mounts the list empty (fresh PTY), then dumps replay / the prompt
  // around the same frame the composer unlocks — often after the list already
  // measured at 0 or the wrong height. mVCP will not re-bind cells until a
  // scroll, which is why the tail stays blank until the user drags. Kick
  // scrollToEnd after first paint, first content, viewport resize, and
  // composer unlock while the user is still following the bottom.
  const followingRef = useRef(true)
  const hadLinesRef = useRef(false)
  const viewportHeightRef = useRef(0)
  const prevDisabledRef = useRef(disabled)

  const stickToBottom = useCallback(() => {
    listRef.current?.scrollToEnd({ animated: false })
  }, [])

  const bottomBtnStyle = useAnimatedStyle(() => ({
    opacity: withTiming(showJumpButtonVal.value, { duration: 200 }),
    pointerEvents: showJumpButtonVal.value > 0 ? 'auto' : 'none',
  }))
  const topBtnStyle = useAnimatedStyle(() => ({
    opacity: withTiming(showTopButtonVal.value, { duration: 200 }),
    pointerEvents: showTopButtonVal.value > 0 ? 'auto' : 'none',
  }))

  const handleScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent
    const y = contentOffset.y
    const scrollingUp = y < prevScrollYRef.current
    prevScrollYRef.current = y
    const distanceFromBottom = contentSize.height - y - layoutMeasurement.height
    const atBottom = distanceFromBottom < 50
    followingRef.current = atBottom
    setShowJumpButton(atBottom ? 0 : 1)
    setShowTopButton(scrollingUp && y > 100 ? 1 : 0)
  }, [])

  const handleContentSizeChange = useCallback(() => {
    const hasLines = rows.length > 0
    const firstContent = hasLines && !hadLinesRef.current
    hadLinesRef.current = hasLines
    if (firstContent) stickToBottom()
  }, [rows.length, stickToBottom])

  const [paneWidth, setPaneWidth] = useState(0)
  const lineFontSize = Platform.OS === 'web' ? ptyLineFontSize(paneWidth) : LINE_BASE_FONT
  const lineFontStyle = useMemo<TextStyle | null>(
    () => (lineFontSize === LINE_BASE_FONT ? null : { fontSize: lineFontSize, lineHeight: Math.round(lineFontSize * 1.5) }),
    [lineFontSize],
  )

  const handleContainerLayout = useCallback((e: LayoutChangeEvent) => {
    if (Platform.OS === 'web') setPaneWidth(e.nativeEvent.layout.width)
    const height = e.nativeEvent.layout.height
    const prevHeight = viewportHeightRef.current
    viewportHeightRef.current = height
    if (
      prevHeight > 0 &&
      Math.abs(height - prevHeight) > 2 &&
      followingRef.current &&
      rows.length > 0
    ) {
      stickToBottom()
    }
  }, [rows.length, stickToBottom])

  useEffect(() => {
    if (rows.length === 0) {
      hadLinesRef.current = false
      followingRef.current = true
    }
  }, [rows.length])

  useEffect(() => {
    const justUnlocked = prevDisabledRef.current && !disabled
    prevDisabledRef.current = disabled
    if (!justUnlocked || rows.length === 0 || !followingRef.current) return
    let cancelled = false
    queueMicrotask(() => {
      if (!cancelled) stickToBottom()
    })
    return () => {
      cancelled = true
    }
  }, [disabled, rows.length, stickToBottom])

  const scrollToBottom = useCallback((animated: boolean) => {
    listRef.current?.scrollToEnd({ animated })
  }, [])

  const jumpToBottom = useCallback(() => {
    followingRef.current = true
    scrollToBottom(true)
    setShowJumpButton(0)
  }, [scrollToBottom])

  const liveDividerLabel = tTerminal('transcript.live')
  const renderItem = useCallback(({ item }: { item: Row }) => {
    switch (item.kind) {
      case 'message':
        return (
          <RenderErrorBoundary tag="transcript_row" rawFallback={item.message.role}>
            <TranscriptRow message={item.message} renderMarkdown={renderMarkdown} />
          </RenderErrorBoundary>
        )
      case 'divider':
        return (
          <View style={styles.divider} testID="terminal-live-divider">
            <View style={[styles.dividerRule, chrome.dividerRule]} />
            <Text style={[styles.dividerLabel, chrome.dividerLabel]}>{liveDividerLabel}</Text>
            <View style={[styles.dividerRule, chrome.dividerRule]} />
          </View>
        )
      case 'line':
        return <LineRow line={item.line} runs={lineStyles?.get(item.line)} userMessageTexts={userMessageTexts} fontStyle={lineFontStyle} />
    }
  }, [chrome, lineFontStyle, lineStyles, liveDividerLabel, renderMarkdown, userMessageTexts])

  // Stable keys: a message by id; a PTY row by content + per-content occurrence.
  // Positional keys broke memoisation: every WS frame's `.slice(-maxLines)`
  // shifted indices, so the list unmounted and remounted every row instead of
  // reusing them. Computed once per `rows` change so keyExtractor can be
  // called in any order.
  const keys = useMemo(() => {
    const counts = new Map<string, number>()
    return rows.map((row) => {
      if (row.kind === 'message') return `m:${row.message.id}`
      if (row.kind === 'divider') return 'divider'
      const c = counts.get(row.line) ?? 0
      counts.set(row.line, c + 1)
      return `${row.line}#${c}`
    })
  }, [rows])
  const keyExtractor = useCallback((_item: Row, i: number) => keys[i], [keys])
  // Per-type recycling pools and height averages — a transcript message and a
  // 18pt PTY row share nothing, and messageItemType splits the messages the
  // way the chat list does (see utils/messageItemType.ts for why).
  const getItemType = useCallback((item: Row) => {
    if (item.kind === 'message') return `msg:${messageItemType(item.message)}`
    return item.kind
  }, [])

  const questionBlock = useMemo(() => {
    if (!onSendKeys) return null
    // Defense in depth on top of parseQuestionBlock's numbered-cursor rule:
    // drop lines the streamer confirmed as user messages so a `❯ <text>`
    // prompt echo can never be scraped as a menu cursor.
    const window = collapsedLines.slice(-30).filter((l) => !isUserLine(stripAnsi(l), userMessageTexts))
    return parseQuestionBlock(window)
  }, [collapsedLines, onSendKeys, userMessageTexts])

  const scrapedCardShown = !activeQuestion && questionBlock !== null
  useEffect(() => {
    onScrapedCardChange?.(scrapedCardShown)
    return () => onScrapedCardChange?.(false)
  }, [scrapedCardShown, onScrapedCardChange])

  const handleOptionSelect = useCallback((_questionIndex: number, optionIndex: number) => {
    if (!onSendKeys || !questionBlock) return
    const start = questionBlock.selectedIndex ?? 0
    const delta = optionIndex - start
    const arrow = delta > 0 ? '\x1b[B' : '\x1b[A'
    const keys = arrow.repeat(Math.abs(delta)) + '\r'
    onSendKeys(keys)
    if (isCodexTrustQuitOption(questionBlock, optionIndex)) onSessionQuit?.()
  }, [onSendKeys, onSessionQuit, questionBlock])

  // Answering hands the tap upward and stops. It does not dismiss the card and
  // it does not choose keystrokes: the answer route owns both the validated
  // POST and its keystroke fallback, and the card only moves once that has been
  // taken. Dismissing here — which is what this did — is what let a tap on a
  // gate that had already closed write stray bytes into the prompt with nothing
  // on screen to say so.
  const handleStructuredSelect = useCallback((questionIndex: number, optionIndex: number, note?: string) => {
    if (!activeQuestion) return
    if (activeQuestion.source === 'permission') {
      onAnswerPermission?.(optionIndex, note)
      return
    }
    if (activeQuestion.source === 'prompt') {
      onAnswerPrompt?.(optionIndex)
      return
    }
    if (!activeQuestion.toolUseId || !onAnswer) return
    const q = activeQuestion.questions[questionIndex]
    onAnswer(activeQuestion.toolUseId, { [q.question]: q.options[optionIndex].label })
  }, [activeQuestion, onAnswer, onAnswerPermission, onAnswerPrompt])

  const handleStructuredSubmitMulti = useCallback((questionIndex: number, optionIndexes: number[]) => {
    if (!activeQuestion?.toolUseId || !onAnswer) return
    const q = activeQuestion.questions[questionIndex]
    onAnswer(activeQuestion.toolUseId, { [q.question]: optionIndexes.map(i => q.options[i].label) })
  }, [activeQuestion, onAnswer])

  // Claude's own rows. Both answer through the same POST; "Chat about this"
  // hands the question on only once the server took it.
  const handleSubmitOther = useCallback((questionIndex: number, text: string) => {
    if (activeQuestion?.source === 'prompt') {
      void onAnswerPromptRow?.({ text })
      return
    }
    if (!activeQuestion?.toolUseId || !onAnswer) return
    onAnswer(activeQuestion.toolUseId, { [activeQuestion.questions[questionIndex].question]: { other: text } })
  }, [activeQuestion, onAnswer, onAnswerPromptRow])

  const handleChatAbout = useCallback(async (questionIndex: number) => {
    if (activeQuestion?.source === 'prompt') {
      if (onAnswerPromptRow && onChatAbout && await onAnswerPromptRow({ chatAbout: true })) {
        onChatAbout(activeQuestion.questions[questionIndex].question)
      }
      return
    }
    if (!activeQuestion?.toolUseId || !onAnswer || !onChatAbout) return
    const question = activeQuestion.questions[questionIndex].question
    if (await onAnswer(activeQuestion.toolUseId, { [question]: CHAT_ABOUT_ANSWER })) onChatAbout(question)
  }, [activeQuestion, onAnswer, onAnswerPromptRow, onChatAbout])

  const listHeader = useMemo(() => {
    if (transcript.length > 0) {
      return <HistoryLoadBoundary hasOlder={hasOlder} isFetching={isFetchingOlder} />
    }
    if (!onViewResumedConversation) return null
    const onSearch = onSearchResumedConversation ?? onViewResumedConversation
    const linkA11y = [
      tTerminal('session.resumedHistoryLinkView'),
      tTerminal('session.resumedHistoryLinkOr').trim(),
      tTerminal('session.resumedHistoryLinkSearch'),
      tTerminal('session.resumedHistoryLinkIn').trim(),
      tTerminal('session.resumedHistoryLinkTail'),
    ].join(' ')
    return (
      <View
        style={[styles.resumedNotice, chrome.resumedNotice]}
        accessibilityLabel={`${tTerminal('session.resumedEmptyScrollback')} ${linkA11y}`}
        testID="terminal-resumed-scrollback-notice"
      >
        <Text style={chrome.resumedNoticeText}>{tTerminal('session.resumedEmptyScrollback')}</Text>
        <Text style={chrome.resumedNoticeLinkRow}>
          <Text
            style={[styles.resumedNoticeLink, chrome.resumedNoticeLink]}
            onPress={onViewResumedConversation}
            accessibilityRole="link"
            accessibilityLabel={tTerminal('session.resumedHistoryLinkView')}
            testID="terminal-resumed-history-view"
          >
            {tTerminal('session.resumedHistoryLinkView')}
          </Text>
          <Text style={[styles.resumedNoticePlain, chrome.resumedNoticePlain]}>{tTerminal('session.resumedHistoryLinkOr')}</Text>
          <Text
            style={[styles.resumedNoticeLink, chrome.resumedNoticeLink]}
            onPress={onSearch}
            accessibilityRole="link"
            accessibilityLabel={tTerminal('session.resumedHistoryLinkSearch')}
            testID="terminal-resumed-history-search"
          >
            {tTerminal('session.resumedHistoryLinkSearch')}
          </Text>
          <Text style={[styles.resumedNoticePlain, chrome.resumedNoticePlain]}>{tTerminal('session.resumedHistoryLinkIn')}</Text>
          <Text
            style={[styles.resumedNoticeLink, chrome.resumedNoticeLink]}
            onPress={onViewResumedConversation}
            accessibilityRole="link"
            accessibilityLabel={tTerminal('session.resumedHistoryLinkTail')}
            testID="terminal-resumed-history-tail"
          >
            {tTerminal('session.resumedHistoryLinkTail')}
          </Text>
        </Text>
      </View>
    )
  }, [chrome, hasOlder, isFetchingOlder, onSearchResumedConversation, onViewResumedConversation, tTerminal, transcript.length])

  return (
    <View style={[styles.container, chrome.container]} onLayout={handleContainerLayout} testID="terminal-output">
      <View style={styles.listArea}>
        <FlashList
          ref={listRef}
          testID="terminal-output-list"
          data={rows}
          // Remount once the first rows exist so startRenderingFromBottom
          // measures against real content, not the empty waking list.
          key={rows.length === 0 ? 'empty' : 'ready'}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          getItemType={getItemType}
          ListHeaderComponent={listHeader}
          {...VIRTUALIZED_LIST_PROPS}
          onStartReached={onStartReached}
          onScroll={handleScroll}
          onLoad={stickToBottom}
          onContentSizeChange={handleContentSizeChange}
          // FlashList's velocity tracker declares "momentum ended" after 100ms
          // without a scroll event. At a 100ms throttle that timer fires
          // mid-scroll, resetting velocity and re-running offset correction
          // while paging older history in — rows past the first screen then
          // stay unmounted.
          scrollEventThrottle={16}
          maintainVisibleContentPosition={CHAT_ANCHOR}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
        />

        <Animated.View style={[styles.jumpBtn, styles.jumpBtnTop, topBtnStyle]} pointerEvents="box-none">
          <TouchableOpacity
            onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })}
            accessibilityLabel={t('nav.scrollToTop')}
            style={[styles.jumpBtnInner, chrome.jumpBtnInner]}
          >
            <Text style={chrome.jumpBtnText}>{t('nav.top')}</Text>
          </TouchableOpacity>
        </Animated.View>

        <Animated.View style={[styles.jumpBtn, bottomBtnStyle]} pointerEvents="box-none">
          <TouchableOpacity
            onPress={jumpToBottom}
            accessibilityLabel={t('nav.scrollToBottom')}
            style={[styles.jumpBtnInner, chrome.jumpBtnInner]}
          >
            <Text style={chrome.jumpBtnText}>{t('nav.bottom')}</Text>
          </TouchableOpacity>
        </Animated.View>
      </View>

      {activeQuestion ? (
        <QuestionCard
          block={activeQuestion}
          onSelect={handleStructuredSelect}
          onSubmitMulti={handleStructuredSubmitMulti}
          busy={answerBusy}
          ghost={answerPhase === 'pending'}
          onCancel={onCancelQuestion}
          onSubmitOther={onChatAbout ? handleSubmitOther : undefined}
          onChatAbout={onChatAbout ? handleChatAbout : undefined}
          onSubmitForm={onAnswerForm}
          formVerdict={formVerdict}
        />
      ) : questionBlock && onSendKeys ? (
        <QuestionCard
          block={questionBlock}
          onSelect={handleOptionSelect}
          onCancel={() => onSendKeys('\x1b')}
        />
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    // PTY rows pin LTR individually (lineRow / lineText). The outer
    // container inherits the app direction so QuestionCard, jump labels
    // and the resumed-history notice follow the selected language.
    flex: 1,
    borderRadius: 12,
    overflow: 'hidden',
    borderWidth: 1,
  },
  // Anchors the jump pills to the list only, so they never float over the
  // QuestionCard rendered beneath it.
  listArea: {
    flex: 1,
  },
  listContent: {
    paddingVertical: 8,
    paddingHorizontal: 4,
  },
  resumedNotice: {
    marginHorizontal: 8,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    gap: 4,
  },
  resumedNoticePlain: {
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 20,
  },
  resumedNoticeLink: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
  },
  divider: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 6,
  },
  dividerRule: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  dividerLabel: {
    fontSize: 13,
    fontWeight: '600',
    fontFamily: 'monospace',
    letterSpacing: 1,
    textTransform: 'uppercase',
  },
  lineRow: {
    ...layoutDirectionStyle('ltr'),
    flexDirection: 'row',
    paddingHorizontal: 8,
    paddingVertical: 1,
    borderRadius: 3,
  },
  lineText: {
    ...ltrContentStyle,
    fontSize: 15,
    fontWeight: '600',
    fontFamily: 'monospace',
    flex: 1,
    lineHeight: 23,
  },
  lineTextUser: {
    fontWeight: '700',
  },
  jumpBtn: {
    position: 'absolute',
    bottom: spacing.md,
    alignSelf: 'center',
  },
  jumpBtnTop: {
    bottom: undefined,
    top: spacing.md,
  },
  jumpBtnInner: {
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 6,
    minHeight: MIN_TOUCH_TARGET,
    justifyContent: 'center',
  },
})

function makeChromeStyles(theme: Theme, rtl: RtlStyleKit) {
  return StyleSheet.create({
    container: {
      backgroundColor: theme.bg.primary,
      borderColor: theme.bg.card,
    },
    resumedNotice: {
      backgroundColor: theme.bg.card,
      borderColor: theme.border,
    },
    resumedNoticePlain: { color: theme.text.secondary },
    resumedNoticeLink: { color: theme.text.accent },
    dividerRule: { backgroundColor: theme.border },
    dividerLabel: { color: theme.text.secondary },
    lineText: { color: theme.text.primary },
    lineTextUser: { color: theme.text.accent },
    jumpBtnInner: {
      backgroundColor: `${theme.text.accent}2e`,
      borderColor: `${theme.text.accent}40`,
    },
    resumedNoticeText: {
      color: theme.text.secondary,
      fontSize: 15,
      fontWeight: '600',
      lineHeight: 20,
      ...rtl.copy,
    },
    resumedNoticeLinkRow: {
      color: theme.text.secondary,
      fontSize: 15,
      fontWeight: '600',
      lineHeight: 20,
      ...rtl.copy,
    },
    jumpBtnText: {
      color: theme.text.primary,
      fontSize: 15,
      fontWeight: '700',
      ...rtl.copy,
    },
  })
}
