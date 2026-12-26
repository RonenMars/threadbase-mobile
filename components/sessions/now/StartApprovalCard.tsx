import { useState } from 'react'
import { Alert, Text, TouchableOpacity, View } from 'react-native'
import { useTranslation } from 'react-i18next'
import { useRouter } from 'expo-router'
import { useQuery } from '@tanstack/react-query'
import { font, radius, spacing } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { useRunRequests } from '@/hooks/useRunRequests'
import { stepLabel } from '@/lib/stepLabel'
import { selectCredential } from '@/services/authed-fetch'
import { answerRunRequest, getFlows } from '@/services/api-client'
import { useServersStore } from '@/stores/servers'
import type { StartRequest } from '@/services/run-requests'

interface Props {
  request: StartRequest
  serverLabel: string
  paired: boolean
  stepCount?: number
  onAnswer: (choice: 'approve' | 'refuse') => Promise<void>
}

export function StartApprovalCard({ request, serverLabel, paired, stepCount, onAnswer }: Props) {
  const { t, i18n } = useTranslation('common')
  const theme = useTheme()
  const [busy, setBusy] = useState(false)
  const steps = request.definition?.steps
  const count = steps?.length ?? stepCount
  const disabled = busy || !paired
  const title = { fontSize: font.base, color: theme.text.primary, fontWeight: '600' as const }
  const detail = { fontSize: font.sm, color: theme.text.secondary }
  async function answer(choice: 'approve' | 'refuse') {
    if (disabled) return
    setBusy(true)
    try {
      await onAnswer(choice)
    } catch {
      Alert.alert(t('approval.error'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <View testID={`start-approval-${request.requestId}`} style={{
      backgroundColor: theme.bg.secondary, borderColor: theme.border, borderWidth: 1,
      borderStartWidth: 3, borderStartColor: theme.text.accent, borderRadius: radius.lg,
      padding: spacing.md, gap: spacing.sm, margin: spacing.sm,
    }}>
      <Text style={title}>{t('approval.title')}</Text>
      <Text style={detail}>{serverLabel}</Text>
      <Text selectable style={detail}>{request.projectPath}</Text>
      <Text style={title}>{request.flow.name}</Text>
      {count !== undefined && <Text style={detail}>{t('flow.steps', { count })}</Text>}
      <Text selectable style={{ color: theme.text.primary, fontSize: font.base }}>{request.message}</Text>
      {steps?.map(step => (
        <View key={step.id} style={{ borderTopWidth: 1, borderColor: theme.border, paddingTop: spacing.sm }}>
          <Text style={title}>{stepLabel(step, i18n.language)}</Text>
          <Text style={detail}>{step.role ?? t('approval.decision')}</Text>
          {step.instructions && <Text selectable style={{ color: theme.text.primary }}>{step.instructions}</Text>}
        </View>
      ))}
      <Text style={detail}>{t('approval.expires', { time: new Date(request.expiresAt).toLocaleTimeString() })}</Text>
      {!paired && <Text style={detail}>{t('approval.pair')}</Text>}
      <View style={{ flexDirection: 'row', gap: spacing.sm }}>
        {(['refuse', 'approve'] as const).map(choice => (
          <TouchableOpacity key={choice} testID={`run-${choice}-${request.requestId}`} accessibilityRole="button"
            disabled={disabled} accessibilityState={{ disabled }} onPress={() => void answer(choice)}
            style={{ flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: radius.md,
              opacity: disabled ? 0.5 : 1, backgroundColor: choice === 'approve' ? theme.text.accent : theme.bg.primary }}>
            <Text style={[title, { color: choice === 'approve' ? theme.text.onAccent : theme.text.primary }]}>
              {choice === 'approve' ? t('approval.approve') : t('approval.refuse')}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
    </View>
  )
}

function RequestCard({ request, serverId, remove, standalone }: {
  request: StartRequest
  serverId: string
  remove: (id: string, requestId: string) => void
  standalone: boolean
}) {
  const server = useServersStore(s => s.servers[serverId])
  const router = useRouter()
  const { t } = useTranslation('common')
  const { data } = useQuery({
    queryKey: ['flows', serverId], queryFn: () => getFlows(serverId), enabled: !request.definition,
    retry: false, meta: { persist: false, silentError: true },
  })
  if (!server) return null
  const flow = Array.isArray(data) ? data.find(f => f?.name === request.flow.name) : undefined
  return <StartApprovalCard request={request} paired={selectCredential(server).kind === 'device'}
    serverLabel={server.label || serverId} stepCount={Array.isArray(flow?.steps) ? flow.steps.length : undefined}
    onAnswer={async choice => {
      if (request.expiresAt <= Date.now()) return
      const result = await answerRunRequest(serverId, request.requestId, choice)
      if (result.status === 'started' && typeof result.sessionId === 'string' && /^[\w-]+$/.test(result.sessionId)) {
        const path = `/session/${result.sessionId}?server=${encodeURIComponent(serverId)}` as const
        if (standalone) router.replace(path)
        else router.push(path)
      } else if (result.status === 'failed_to_start') {
        Alert.alert(t('approval.failed'))
      } else if (result.status !== 'expired' && result.status !== 'refused') {
        throw new Error('Invalid run answer')
      }
      remove(serverId, request.requestId)
    }} />
}

export function StartApprovals({ requestId, serverId }: { requestId?: string; serverId?: string }) {
  const { requests, remove, loading, failed } = useRunRequests(requestId, serverId)
  const { t } = useTranslation('common')
  const theme = useTheme()
  if (requestId && !requests.length && !loading) {
    return <Text style={{ color: theme.text.secondary, padding: spacing.md }}>{failed ? t('approval.error') : t('approval.closed')}</Text>
  }
  return <>{requests.map(row => <RequestCard key={`${row.serverId}:${row.request.requestId}`} {...row} remove={remove} standalone={!!requestId} />)}</>
}
