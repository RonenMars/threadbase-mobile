import React, { useCallback } from 'react'
import { ScrollView, StyleSheet } from 'react-native'
import { useFocusEffect, useLocalSearchParams } from 'expo-router'
import { useTranslation } from 'react-i18next'
import { rememberFocusedPath } from '@/lib/openLiveSurface'
import { SafeAreaView } from 'react-native-safe-area-context'
import { InlineError } from '@/components/alerts/InlineError'
import { ChatMarkdown } from '@/components/conversation/ChatMarkdown'
import { ScreenHeader } from '@/components/shared/ScreenHeader'
import { SkeletonBox } from '@/components/ui/Skeleton'
import { radius, spacing, type Theme } from '@/constants/theme'
import { useAttemptOutput } from '@/hooks/useRunState'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import { parseMarkdown } from '@/lib/markdown'

type Params = { server: string; session: string; turn: string; step: string; attempt: string; label?: string }

/** One attempt of a run's step, to read only. Back returns to the run. */
export default function AttemptScreen() {
  const { server, session, turn, step, attempt, label } = useLocalSearchParams<Params>()
  const { t } = useTranslation('conversation')
  useFocusEffect(
    useCallback(() => {
      rememberFocusedPath('/session/attempt')
    }, []),
  )
  const { styles } = useThemedStyles(makeStyles)
  const { data, isPending, refetch } = useAttemptOutput({
    serverId: server,
    sessionId: session,
    turnId: turn,
    step,
    attempt: Number(attempt),
  })

  return (
    <SafeAreaView style={styles.root} testID="attempt-screen">
      <ScreenHeader title={t('multiAgent.attemptTitle', { step: label || step, attempt })} />
      <ScrollView contentContainerStyle={styles.content}>
        {isPending ? (
          <SkeletonBox height={48} borderRadius={radius.md} />
        ) : data ? (
          <ChatMarkdown blocks={parseMarkdown(data)} selectable />
        ) : (
          <InlineError
            title={t('multiAgent.attemptUnreadableTitle')}
            message={t('multiAgent.attemptUnreadable')}
            onRetry={() => void refetch()}
            testID="attempt-unreadable"
          />
        )}
      </ScrollView>
    </SafeAreaView>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.bg.primary },
    content: { padding: spacing.md },
  })
}
