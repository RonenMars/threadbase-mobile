import React, { useMemo, useState } from 'react'
import { View, Text, Pressable, StyleSheet } from 'react-native'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { HighlightText } from 'one-more-highlight/native'
import { font, spacing, type Theme } from '@/constants/theme'
import type { ProviderName } from '@/constants/providers'
import { showsProviderMark } from '@/lib/providerDominance'
import { ProviderMark } from './ProviderMark'
import { useTheme } from '@/contexts/ThemeContext'
import { LiveDot } from '@/components/sessions/LiveDot'
import { colorForToken } from '@/components/sessions/SessionStatusBadge'
import { StateBadge, isLiveTier } from '@/components/sessions/StateBadge'
import { tierColorToken, type ExternalTurnState, type SessionTier } from '@/lib/sessionPresentation'
import { formatListTime, formatListTimeAccessible } from './formatListTime'
import { pathDisplay, type PathDisplayMode } from './pathDisplay'
import { MessagePreview, type MessagePreviewMode } from './MessagePreview'
import { ServerChip, type ServerChipVariant } from './ServerChip'
import { SERVER_COLOR_DEFAULT, initialsFor } from './serverPalette'
import type { SearchMatch } from '@/types/api'

export type ConversationListDensity = 'comfortable' | 'compact' | 'chip'
export type ConversationListLeading = 'avatar' | 'dot' | 'depth' | 'none'
export type ConversationListServerMode = 'auto' | 'always' | 'never'

export interface ConversationListItemProps {
  /** Primary identity. When undefined or empty, falls back to `path`. */
  title?: string | null
  /** Path used by `pathDisplay`. Required if `title` is missing. */
  path?: string | null
  /** Other visible paths on the same screen — feeds `pathDisplay` smart mode. */
  siblings?: readonly string[]
  /** Timestamp shown in the meta column. ISO string, epoch ms, or Date. */
  timestamp?: string | number | Date | null
  /** Title line cap; defaults to 1. */
  titleLines?: number
  /** Leads the meta line, e.g. a sub-agent's type. */
  metaLead?: string | null
  /** Total messages in the conversation (used by `auto` preview + count chip). */
  messageCount?: number
  /** Git branch shown next to msg count, in JetBrains Mono. */
  branch?: string | null
  /**
   * Session rows only. Drives the dot colour and pulse, the rail colour while
   * live, and the state word at the head of the meta line.
   */
  tier?: SessionTier
  /** The turn shown by the External dot; rows without one show the not-known dot. */
  externalTurnState?: ExternalTurnState | null

  /** Optional message snapshots used by `MessagePreview`. */
  firstMessage?: { text: string } | null
  lastMessage?: { text: string } | null
  preview?: string | null
  lastOutput?: string | null

  /** Multi-server identity. When provided AND `showServer` resolves true, the row paints a 3px left strip + chip. */
  serverLabel?: string | null
  serverColor?: string | null
  /** Used by the `letter` variant if `serverLabel` is missing — pass the existing label/id. */
  serverFallback?: string

  /** Layout. */
  density?: ConversationListDensity
  leading?: ConversationListLeading
  /** Depth used when `leading='depth'`. */
  depth?: number
  pathDisplayMode?: PathDisplayMode
  /** Cap on path parent length passed through to `pathDisplay`. */
  parentMaxChars?: number

  /** Preview rendering mode. */
  previewMode?: MessagePreviewMode

  /** Server indicator behaviour. */
  showServer?: ConversationListServerMode
  serverChipVariant?: ServerChipVariant
  /** Total active servers in the app — used to resolve `showServer === 'auto'`. */
  activeServerCount?: number
  /**
   * Force the server chip even when `showServer === 'auto'` would hide it —
   * used when the same project path exists on multiple servers.
   */
  forceServerChip?: boolean

  /** Search-result inline substring highlight. */
  highlight?: string
  /** `/api/search` matches — render the matched passage instead of the generic preview. */
  matches?: SearchMatch[] | null

  /** Toggles. */
  showCount?: boolean
  showBranch?: boolean

  /** Source provider — omitted when unknown. */
  provider?: ProviderName
  /** The screen's majority provider; a mark renders only on rows that differ from it. */
  dominantProvider?: ProviderName
  /** Rendered at the end of the tail, inside the row's press target. */
  trailing?: React.ReactNode

  onPress?: () => void
  onLongPress?: () => void
  onServerPress?: () => void
  onServerLongPress?: () => void

  testID?: string
}

const STRIP_WIDTH = 3
const STRIP_RADIUS = 2

function externalDotFor(state: ExternalTurnState | null | undefined, theme: Theme) {
  switch (state) {
    case 'working':
      return { live: true, color: theme.status.running }
    case 'waiting':
      return { live: true, color: theme.status.waiting }
    case 'idle':
      return { live: false, color: theme.status.idle }
    default:
      // Static, so "alive, state not known" does not look like working.
      return { live: false, color: theme.status.running }
  }
}

function externalDotText(state: ExternalTurnState | null | undefined, t: TFunction<'sessions'>) {
  switch (state) {
    case 'working':
      return t('externalDot.working')
    case 'waiting':
      return t('externalDot.waiting')
    case 'idle':
      return t('externalDot.idle')
    default:
      return t('externalDot.unknown')
  }
}

function shouldShowServer(
  mode: ConversationListServerMode,
  activeServerCount: number | undefined,
  hasLabel: boolean,
  forceServerChip: boolean,
): boolean {
  if (!hasLabel) return false
  if (mode === 'never') return false
  if (mode === 'always' || forceServerChip) return true
  return (activeServerCount ?? 0) > 1
}

export function ConversationListItem(props: ConversationListItemProps) {
  const theme = useTheme()
  const { t } = useTranslation('sessions')
  const styles = makeStyles(theme)
  const {
    title,
    path,
    siblings,
    timestamp,
    titleLines = 1,
    metaLead,
    messageCount,
    branch,
    tier,
    externalTurnState,
    firstMessage,
    lastMessage,
    preview,
    lastOutput,
    serverLabel,
    serverColor,
    serverFallback,
    density = 'comfortable',
    leading = 'avatar',
    depth = 0,
    pathDisplayMode = 'smart',
    parentMaxChars,
    previewMode = 'auto',
    showServer = 'auto',
    serverChipVariant = 'label',
    activeServerCount,
    forceServerChip = false,
    highlight,
    matches,
    showCount = true,
    showBranch = true,
    provider,
    dominantProvider,
    trailing,
    onPress,
    onLongPress,
    onServerPress,
    onServerLongPress,
    testID,
  } = props

  const tierColor = tier ? colorForToken(theme, tierColorToken(tier)) : null
  const liveRow = tier ? isLiveTier(tier) : false
  // Rows drop the External and Resumable words; External keeps its live marker.
  const badgeTier = tier === 'external' || tier === 'resumable' ? undefined : tier
  const serverVisible = shouldShowServer(
    showServer,
    activeServerCount,
    Boolean(serverLabel),
    forceServerChip,
  )
  const externalLiveDot = !serverVisible && tier === 'external'
  const externalDot = externalDotFor(externalTurnState, theme)
  const externalDotLabel = tier === 'external' ? externalDotText(externalTurnState, t) : undefined
  const stripColor = serverVisible
    ? (serverColor ?? SERVER_COLOR_DEFAULT)
    : (liveRow && !externalLiveDot ? tierColor : null)
  const [stripHeight, setStripHeight] = useState(0)

  // Path rendering — only consulted when no title.
  const pathParts = useMemo(() => {
    if (title) return null
    if (!path) return null
    return pathDisplay(path, {
      mode: pathDisplayMode,
      siblings,
      parentMaxChars,
    })
  }, [title, path, pathDisplayMode, siblings, parentMaxChars])

  // The visible primary line: title when present, otherwise the path suffix.
  const primaryText = title?.trim() || pathParts?.suffix || ''

  const timeText = timestamp ? formatListTime(timestamp) : ''
  const timeA11y = timestamp ? formatListTimeAccessible(timestamp) : undefined

  // Chip density skips most of the chrome — used in QuickAccessChip.
  const isChip = density === 'chip'
  const isCompact = density === 'compact'

  const indentPx = leading === 'depth' ? Math.max(0, depth) * 16 : 0

  // Title-line highlight (case-insensitive substring tint).
  const highlightNeedle = highlight?.trim()
  const renderTitle = () => {
    if (!primaryText) return null
    if (!highlightNeedle) return <Text style={styles.title} numberOfLines={titleLines}>{primaryText}</Text>
    return (
      <HighlightText
        text={primaryText}
        searchWords={[highlightNeedle]}
        highlightStyle={styles.match}
        style={styles.title}
        textProps={{ numberOfLines: titleLines }}
      />
    )
  }

  const showPreview = !isChip && previewMode !== 'none'
  const showMeta = !isChip && (showBranch || showCount || Boolean(metaLead))
  const metaPieces: string[] = []
  if (metaLead) metaPieces.push(metaLead)
  if (showBranch && branch) metaPieces.push(branch)
  if (showCount && typeof messageCount === 'number') metaPieces.push(t('card.messages', { count: messageCount }))
  const metaText = showMeta && metaPieces.length > 0 ? metaPieces.join(' · ') : null

  const Wrapper = onPress || onLongPress ? Pressable : View
  const wrapperProps =
    onPress || onLongPress
      ? {
          onPress,
          onLongPress,
          accessibilityRole: 'button' as const,
        }
      : {}

  return (
    <Wrapper
      {...wrapperProps}
      testID={testID}
      style={[
        styles.row,
        isCompact && styles.rowCompact,
        isChip && styles.rowChip,
      ]}
    >
      {/* Left server-identity strip or live-state marker. */}
      <View
        style={[
          styles.strip,
          externalLiveDot && styles.dotRail,
          stripColor ? { backgroundColor: stripColor } : null,
        ]}
        testID={externalLiveDot && testID ? `${testID}-status-marker` : undefined}
        // Not `accessible`: the row's button reads this label along with its own text.
        accessibilityLabel={externalLiveDot ? externalDotLabel : undefined}
        onLayout={externalLiveDot
          ? ({ nativeEvent }) => {
              const height = nativeEvent.layout.height
              setStripHeight((current) => current === height ? current : height)
            }
          : undefined}
      >
        {externalLiveDot && stripHeight > 0 ? (
          <LiveDot {...externalDot} size={stripHeight * 0.25} />
        ) : null}
      </View>

      {/* Leading slot: avatar / dot / depth indent / nothing. */}
      {leading === 'avatar' && !isChip && (
        <View style={styles.avatar}>
          <Text style={styles.avatarText} numberOfLines={1}>
            {initialsFor(serverFallback ?? serverLabel ?? primaryText, '?')}
          </Text>
        </View>
      )}
      {leading === 'dot' && !isChip && (
        <View style={styles.dotSlot} />
      )}
      {leading === 'depth' && !isChip && (
        <View style={[styles.depthSlot, { width: indentPx + 12 }]} />
      )}

      {/* Body — primary line + optional secondary lines. */}
      <View style={styles.body}>
        {/* Parent-path line shown above the suffix when no title (smart / suffix / full modes). */}
        {!title && pathParts?.parent ? (
          <Text style={styles.parent} numberOfLines={1}>{pathParts.parent}</Text>
        ) : null}

        {serverVisible && tier === 'external' ? (
          <View style={styles.titleRow}>
            <View
              testID={testID ? `${testID}-status-marker` : undefined}
              accessibilityLabel={externalDotLabel}
            >
              <LiveDot {...externalDot} size={7} />
            </View>
            <View style={styles.titleBody}>{renderTitle()}</View>
          </View>
        ) : renderTitle()}

        {showPreview ? (
          <MessagePreview
            mode={previewMode}
            firstMessage={firstMessage}
            lastMessage={lastMessage}
            preview={preview}
            lastOutput={lastOutput}
            messageCount={messageCount}
            highlight={highlight}
            matches={matches}
            rowTitle={primaryText}
          />
        ) : null}

        {!isChip && (badgeTier || metaText) ? (
          <View style={styles.metaRow}>
            {badgeTier ? <StateBadge tier={badgeTier} /> : null}
            {metaText ? (
              <Text style={styles.meta} numberOfLines={1}>{metaText}</Text>
            ) : null}
          </View>
        ) : null}
      </View>

      {/* Trailing meta column: time + server chip + provider mark when non-dominant. */}
      {/* Compact rows are one line tall, so the tail lays out sideways: a mark
          under the time would make only the non-dominant rows taller. */}
      {!isChip ? (
        <View style={[styles.tail, isCompact && styles.tailCompact]}>
          {timeText ? (
            <Text
              style={styles.time}
              accessibilityLabel={timeA11y}
              numberOfLines={1}
            >
              {timeText}
            </Text>
          ) : null}

          {serverVisible && serverLabel ? (
            <ServerChip
              label={serverLabel}
              color={serverColor ?? SERVER_COLOR_DEFAULT}
              variant={serverChipVariant}
              onPress={onServerPress}
              onLongPress={onServerLongPress}
            />
          ) : null}
          {provider != null && showsProviderMark(provider, dominantProvider) ? <ProviderMark provider={provider} /> : null}
          {trailing}
        </View>
      ) : null}
    </Wrapper>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.md,
      minHeight: 64,
    },
    rowCompact: {
      minHeight: 48,
      paddingVertical: spacing.xs + 2,
    },
    rowChip: {
      minHeight: 28,
      paddingVertical: 0,
      paddingHorizontal: spacing.sm,
    },
    strip: {
      width: STRIP_WIDTH,
      alignSelf: 'stretch',
      borderRadius: STRIP_RADIUS,
      marginVertical: spacing.xs,
    },
    dotRail: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatar: {
      width: 28,
      height: 28,
      borderRadius: 6,
      backgroundColor: theme.bg.card,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarText: {
      color: theme.text.secondary,
      fontSize: font.xs,
      fontWeight: '700',
    },
    dotSlot: {
      width: 12,
      alignItems: 'center',
      justifyContent: 'center',
    },
    depthSlot: {
      height: 1,
    },
    body: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    titleBody: {
      flex: 1,
      minWidth: 0,
    },
    parent: {
      color: theme.text.secondary,
      fontSize: font.xs - 1,
      fontWeight: '500',
    },
    title: {
      color: theme.text.primary,
      fontSize: font.sm,
      fontWeight: '600',
      lineHeight: font.sm + 5,
    },
    metaRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    meta: {
      color: theme.text.secondary,
      fontSize: font.xs,
      lineHeight: font.xs + 4,
      flexShrink: 1,
    },
    match: {
      backgroundColor: `${theme.text.accent}38`,
      color: theme.text.primary,
    },
    tail: {
      alignItems: 'flex-end',
      gap: 4,
      flexShrink: 0,
    },
    tailCompact: {
      flexDirection: 'row-reverse',
      alignItems: 'center',
      gap: spacing.xs + 2,
    },
    time: {
      color: theme.text.secondary,
      fontSize: font.xs,
      fontWeight: '500',
    },
  })
}
