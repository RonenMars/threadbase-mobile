import { View, Text, StyleSheet, ActivityIndicator } from 'react-native'
import { useTranslation } from 'react-i18next'
import { font, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { LiveDot } from './LiveDot'
import {
  deriveSessionPresentation,
  type SessionColorToken,
  type SessionPresentationInput,
} from '@/lib/sessionPresentation'
import { getSessionTierLabel } from './StateBadge'

interface Props {
  /** Kind, label and colour all come from the shared presentation helper. */
  session: SessionPresentationInput
  isRefetching?: boolean
}

export function colorForToken(theme: Theme, token: SessionColorToken): string {
  switch (token) {
    case 'running':
      return theme.status.running
    case 'waiting':
      return theme.status.waiting
    case 'completed':
      return theme.status.completed
    case 'failed':
      return theme.status.failed
    case 'idle':
    default:
      return theme.status.idle
  }
}

export function SessionStatusBadge({ session, isRefetching }: Props) {
  const theme = useTheme()
  const { t } = useTranslation('sessions')
  const styles = makeStyles(theme)

  const presentation = deriveSessionPresentation(session)
  if (presentation.tier === 'resumable') return null
  const color = colorForToken(theme, presentation.colorToken)
  const label = getSessionTierLabel(presentation.tier, t)

  return (
    <View style={styles.row} testID={`session-status-${presentation.kind}`}>
      {isRefetching ? (
        <ActivityIndicator size="small" color={color} style={styles.spinner} />
      ) : (
        <LiveDot live={presentation.live} color={color} size={7} />
      )}
      <Text style={[styles.label, { color }]}>{label}</Text>
    </View>
  )
}

function makeStyles(_theme: Theme) {
  return StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
  },
  spinner: {
    transform: [{ scale: 0.6 }],
  },
  label: {
    fontSize: font.xs,
    fontWeight: '500',
  },
  })
}
