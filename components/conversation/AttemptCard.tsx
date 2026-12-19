import React from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import type { TFunction } from 'i18next'
import { CaretRight } from 'phosphor-react-native'
import { useTranslation } from 'react-i18next'
import { MIN_TOUCH_TARGET } from '@/constants/a11y'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import { firstStrongDirection, textDirectionStyle, type RtlStyleKit } from '@/lib/rtl'
import type { RunAttempt } from '@/types/api'

/** Null for a status this build does not know: the card then goes without one. */
export function attemptStateLabel(attempt: RunAttempt, t: TFunction<'conversation'>): string | null {
  switch (attempt.status) {
    case 'running':
      return t('multiAgent.attemptState.running')
    case 'done':
      return attempt.approved === false
        ? t('multiAgent.attemptState.changesRequested')
        : t('multiAgent.attemptState.done')
    case 'stopped':
      return t('multiAgent.attemptState.stopped')
    case 'failed':
      return t('multiAgent.attemptState.failed')
    default:
      return null
  }
}

export function attemptStateColor(attempt: RunAttempt | undefined, theme: Theme): string {
  switch (attempt?.status) {
    case 'running':
      return theme.status.running
    case 'done':
      return attempt.approved === false ? theme.status.waiting : theme.status.completed
    case 'failed':
      return theme.status.failed
    default:
      return theme.status.idle
  }
}

interface Props {
  attempt: RunAttempt
  /** The step's name in the app's language. */
  label: string
  /** The name of the checking step that returned the work. */
  sentBackBy?: string
  /** Absent for an attempt with no output to open. */
  onPress?: () => void
}

export function AttemptCard({ attempt, label, sentBackBy, onPress }: Props) {
  const { t } = useTranslation('conversation')
  const { styles, theme, rtl } = useThemedStyles(makeStyles)
  const state = attemptStateLabel(attempt, t)
  return (
    <TouchableOpacity
      style={styles.card}
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      testID={`attempt-card-${attempt.step}-${attempt.attempt}`}
    >
      <View style={styles.body}>
        <Text style={[styles.title, textDirectionStyle(firstStrongDirection(label) ?? rtl.direction)]}>
          {t('multiAgent.attemptTitle', { step: label, attempt: attempt.attempt })}
        </Text>
        {state ? <Text style={[styles.state, { color: attemptStateColor(attempt, theme) }]}>{state}</Text> : null}
        {sentBackBy ? <Text style={styles.detail}>{t('multiAgent.sentBackBy', { step: sentBackBy })}</Text> : null}
        {attempt.notes ? (
          <Text
            style={[styles.notes, textDirectionStyle(firstStrongDirection(attempt.notes) ?? rtl.direction)]}
            numberOfLines={6}
          >
            {attempt.notes}
          </Text>
        ) : null}
      </View>
      {onPress ? <CaretRight size={16} color={theme.text.secondary} mirrored={rtl.isRTL} /> : null}
    </TouchableOpacity>
  )
}

function makeStyles(theme: Theme, rtl: RtlStyleKit) {
  return StyleSheet.create({
    card: {
      ...rtl.overlay,
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      minHeight: MIN_TOUCH_TARGET,
      marginHorizontal: spacing.md,
      marginVertical: spacing.xs,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.bg.card,
    },
    body: { flex: 1, gap: 2 },
    title: { color: theme.text.primary, fontSize: font.base, fontWeight: '600' },
    state: { fontSize: font.sm, ...rtl.copy },
    detail: { color: theme.text.secondary, fontSize: font.sm, ...rtl.copy },
    notes: { color: theme.text.primary, fontSize: font.sm },
  })
}
