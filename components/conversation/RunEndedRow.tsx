import React from 'react'
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import type { RerunChoice, RunEnding } from '@threadbase-sh/agent-types'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import { MIN_TOUCH_TARGET } from '@/constants/a11y'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import { firstStrongDirection, textDirectionStyle, type RtlStyleKit } from '@/lib/rtl'

interface Props {
  ending: RunEnding
  /** The name of the step that failed, when the run still tells. */
  failedStep?: string
  reason?: string | null
  /** The names of the checks a person overruled. */
  overruled?: string[]
  /** The name of the step the run ended at. Without it there is nothing to run again from. */
  continueFrom?: string
  disabled?: boolean
  onRerun?: (choice: RerunChoice['choice']) => void
}

function endingTitle(ending: RunEnding, failedStep: string | undefined, t: TFunction<'conversation'>): string {
  switch (ending) {
    case 'finished':
      return t('multiAgent.ended.finished')
    case 'stopped':
      return t('multiAgent.ended.stopped')
    case 'failed':
      return failedStep ? t('multiAgent.ended.failedAt', { step: failedStep }) : t('multiAgent.ended.failed')
    default:
      // An ending from a newer server.
      return t('multiAgent.ended.other')
  }
}

export function RunEndedRow({ ending, failedStep, reason, overruled = [], continueFrom, disabled, onRerun }: Props) {
  const { t } = useTranslation('conversation')
  const { styles, rtl } = useThemedStyles(makeStyles)
  const failed = ending === 'failed'
  const overruledNames = overruled.join(t('multiAgent.ended.nameSeparator'))
  return (
    <View style={[styles.row, failed && styles.rowFailed]} testID="run-ended">
      <Text style={[styles.title, failed && styles.titleFailed]}>{endingTitle(ending, failedStep, t)}</Text>
      {reason ? (
        <Text style={[styles.detail, textDirectionStyle(firstStrongDirection(reason) ?? rtl.direction)]}>{reason}</Text>
      ) : null}
      {overruled.length > 0 ? (
        <Text style={[styles.detail, rtl.copy]}>{t('multiAgent.ended.overruled', { steps: overruledNames })}</Text>
      ) : null}
      {continueFrom ? (
        <View style={styles.actions}>
          <TouchableOpacity
            style={[styles.button, disabled && styles.buttonDisabled]}
            onPress={() => onRerun?.('start')}
            disabled={disabled}
            accessibilityRole="button"
            testID="run-again-start"
          >
            <Text style={styles.buttonText}>{t('multiAgent.ended.runAgain')}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.button, disabled && styles.buttonDisabled]}
            onPress={() => onRerun?.('continue')}
            disabled={disabled}
            accessibilityRole="button"
            testID="run-again-continue"
          >
            <Text style={styles.buttonText}>{t('multiAgent.ended.continueFrom', { step: continueFrom })}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </View>
  )
}

function makeStyles(theme: Theme, rtl: RtlStyleKit) {
  return StyleSheet.create({
    row: {
      marginHorizontal: spacing.md,
      marginVertical: spacing.sm,
      padding: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.border,
      gap: spacing.xs,
    },
    rowFailed: { borderColor: theme.text.danger },
    title: { color: theme.text.primary, fontSize: font.sm, fontWeight: '600', ...rtl.copy },
    titleFailed: { color: theme.text.danger },
    detail: { color: theme.text.secondary, fontSize: font.sm },
    actions: { ...rtl.overlay, flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.xs },
    button: {
      minHeight: MIN_TOUCH_TARGET,
      justifyContent: 'center',
      paddingHorizontal: spacing.md,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.border,
      backgroundColor: theme.bg.card,
    },
    buttonDisabled: { opacity: 0.4 },
    buttonText: { color: theme.text.accent, fontSize: font.sm, fontWeight: '600', ...rtl.copy },
  })
}
