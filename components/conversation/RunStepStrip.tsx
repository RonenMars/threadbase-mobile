import React from 'react'
import { ScrollView, StyleSheet, Text, View } from 'react-native'
import { useTranslation } from 'react-i18next'
import { attemptStateColor, attemptStateLabel } from '@/components/conversation/AttemptCard'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import { firstStrongDirection, textDirectionStyle, useAppDirection, type RtlStyleKit } from '@/lib/rtl'
import { stepLabel } from '@/lib/stepLabel'
import type { LiveRunState } from '@/types/api'

interface Props {
  run: LiveRunState
}

/** The run's own steps in order, each with how its latest attempt stands. */
export function RunStepStrip({ run }: Props) {
  const { t } = useTranslation('conversation')
  const { styles, theme, rtl } = useThemedStyles(makeStyles)
  const { language } = useAppDirection()
  return (
    <ScrollView style={styles.strip} contentContainerStyle={styles.steps} testID="run-step-strip">
      {run.steps.map((step) => {
        const latest = run.attempts.filter((a) => a.step === step.id).at(-1)
        const label = stepLabel(step, language)
        const state = latest ? attemptStateLabel(latest, t) : t('multiAgent.attemptState.notStarted')
        const spoken = state ? `${label}, ${state}` : label
        return (
          <View
            key={step.id}
            style={[styles.step, latest?.status === 'running' && styles.running]}
            accessible
            accessibilityLabel={spoken}
            testID={`run-step-${step.id}`}
          >
            <View style={[styles.dot, { backgroundColor: attemptStateColor(latest, theme) }]} />
            <Text
              style={[
                styles.label,
                latest && styles.reached,
                textDirectionStyle(firstStrongDirection(label) ?? rtl.direction),
              ]}
            >
              {label}
            </Text>
          </View>
        )
      })}
    </ScrollView>
  )
}

function makeStyles(theme: Theme, rtl: RtlStyleKit) {
  return StyleSheet.create({
    // Wraps, so every step shows without scrolling sideways; a very long flow scrolls instead of filling the screen.
    strip: {
      flexGrow: 0,
      flexShrink: 0,
      maxHeight: 112,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
    },
    steps: {
      ...rtl.overlay,
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: spacing.xs,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm,
    },
    step: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
      paddingHorizontal: spacing.sm,
      paddingVertical: spacing.xs,
      borderRadius: radius.md,
      borderWidth: 1,
      borderColor: theme.border,
    },
    running: { borderColor: theme.status.running },
    dot: { width: 8, height: 8, borderRadius: 4 },
    label: { color: theme.text.secondary, fontSize: font.xs },
    reached: { color: theme.text.primary },
  })
}
