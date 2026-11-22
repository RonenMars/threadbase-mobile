import { useEffect, useState } from 'react'
import { View, Text, Pressable, StyleSheet } from 'react-native'
import { useTranslation } from 'react-i18next'
import { ArrowRight } from 'phosphor-react-native'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { MONO_FONT } from '@/constants/mono'
import { useTheme } from '@/contexts/ThemeContext'
import { StateBadge, getSessionTierLabel } from '@/components/sessions/StateBadge'
import { formatWaitSince, waitSinceIso } from '@/components/sessions/shared/formatCoarseElapsed'
import { shortPath } from '@/components/sessions/shared/pathTail'
import { needsYouLine } from '@/lib/boardPrompts'
import { useSessionRowActions } from '@/hooks/useSessionRowActions'
import { EndSessionStatus } from '@/components/sessions/EndSessionStatus'
import type { ProviderName } from '@/constants/providers'
import type { MultiSession } from '@/types/api'
import { SwipeableRow } from '@/components/sessions/shared/SwipeableRow'
import { SessionQuestionModal } from '@/components/sessions/shared/SessionQuestionModal'
import { LiveCard } from './LiveCard'
import { isSplitSelected, useSplitSelectedId } from '@/lib/webModal'

/** Wait stamps are fixed, so the card ticks locally or the number freezes. */
function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [enabled])
  return now
}

interface Props {
  session: MultiSession
  title: string
  serverLabel?: string | null
  serverColor?: string | null
  dominantProvider?: ProviderName
  isFirst?: boolean
  /** An answer landed or the prompt moved on: the list's `pendingPrompts` are out of date. */
  onPromptsChanged: () => void
}

/**
 * The only row that earns a whole card and an action line: a live process
 * waiting on the user. The mono block appears only while a question is open and shows its text;
 * a long press on it opens the answers, a tap opens the session.
 */
export function NeedsYouCard({ session, title, serverLabel, serverColor, dominantProvider, isFirst, onPromptsChanged }: Props) {
  const theme = useTheme()
  const { t } = useTranslation('sessions')
  const selected = isSplitSelected(useSplitSelectedId(), session)
  const styles = makeStyles(theme)
  const { handlePress, handleLongPress, handleMenuPress, overlays, endStatus, swipe } = useSessionRowActions(session, title)
  const stamp = waitSinceIso(session)
  const now = useNow(stamp != null)
  const wait = formatWaitSince(stamp, now)
  const qualifier = wait ? t('row.waitingFor', { elapsed: wait }) : undefined
  const tierLabel = getSessionTierLabel('needsYou', t)
  const accessibilityLabel = qualifier ? `${title}, ${tierLabel}, ${qualifier}` : `${title}, ${tierLabel}`
  const line = needsYouLine(session)
  const [answering, setAnswering] = useState(false)
  const projectLabel = shortPath(session.projectPath)

  return (
    <SwipeableRow leading={swipe.leading} trailing={swipe.trailing}>
      <LiveCard
        selected={selected}
        title={title}
        color={theme.status.waiting}
        emphasis="solid"
        serverLabel={serverLabel}
        serverColor={serverColor}
        provider={session.provider}
        dominantProvider={dominantProvider}
        onPress={handlePress}
        onLongPress={handleLongPress}
        onMenuPress={handleMenuPress}
        accessibilityLabel={accessibilityLabel}
        draft={{ serverId: session.serverId, sessionId: session.id }}
        testID={`session-row-${session.id}`}
        isFirst={isFirst}
        action={line ? (
          <Pressable
            onPress={handlePress}
            onLongPress={line.question ? () => setAnswering(true) : undefined}
            accessibilityRole="button"
            accessibilityLabel={line.question ? t('row.showQuestion', { title }) : t('row.openSession', { title })}
            testID={line.question ? `question-bar-${session.id}` : `tail-bar-${session.id}`}
          >
            <Text style={styles.output} numberOfLines={1}>{line.text}</Text>
          </Pressable>
        ) : null}
        footer={
          <View style={styles.footer}>
            {projectLabel ? (
              <Text style={styles.footerMono} numberOfLines={1}>{projectLabel}</Text>
            ) : null}
            {session.branch ? (
              <>
                {projectLabel ? <Text style={styles.footerSep}>·</Text> : null}
                <Text style={styles.footerMono} numberOfLines={1}>{session.branch}</Text>
              </>
            ) : null}
            <View style={styles.open}>
              <Text style={styles.openText}>{t('row.open')}</Text>
              <ArrowRight size={12} color={theme.text.accent} weight="bold" />
            </View>
          </View>
        }
        after={
          <>
            <EndSessionStatus {...endStatus} />
            {overlays}
            {answering ? (
              <SessionQuestionModal
                session={session}
                title={title}
                onClose={() => setAnswering(false)}
                onPromptsChanged={onPromptsChanged}
              />
            ) : null}
          </>
        }
      >
        <StateBadge tier="needsYou" qualifier={qualifier} />
      </LiveCard>
    </SwipeableRow>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    output: {
      fontFamily: MONO_FONT,
      fontSize: font.xs,
      lineHeight: font.xs + 4,
      color: theme.text.primary,
      backgroundColor: theme.bg.primary,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: radius.sm,
      paddingVertical: spacing.sm - 1,
      paddingHorizontal: spacing.sm,
    },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
    },
    footerMono: {
      flexShrink: 1,
      fontFamily: MONO_FONT,
      fontSize: font.xs,
      color: theme.text.secondary,
    },
    footerSep: { color: theme.text.secondary, opacity: 0.45, fontSize: font.xs },
    open: {
      marginStart: 'auto',
      flexDirection: 'row',
      alignItems: 'center',
      gap: 3,
      flexShrink: 0,
    },
    openText: {
      color: theme.text.accent,
      fontSize: font.xs,
      fontWeight: '600',
    },
  })
}
