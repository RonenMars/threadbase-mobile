import React, { useMemo } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useLocalSearchParams } from 'expo-router'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Plugs, PlugsConnected, WarningCircle } from 'phosphor-react-native'
import { type Theme, font, spacing } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { MIN_TOUCH_TARGET } from '@/constants/a11y'
import { LiveControlBar } from '@/components/live/LiveControlBar'
import { LiveScreenView } from '@/components/live/LiveScreenView'
import { useLiveControl } from '@/hooks/useLiveControl'
import { type LiveProblem, type LiveUnavailable, liveUnavailableFor } from '@/lib/liveControl'
import { useServersStore } from '@/stores/servers'

function problemCopy(problem: LiveProblem, t: TFunction<'terminal'>): string {
  switch (problem) {
    case 'screen_changed':
      return t('liveControl.problem.screenChanged')
    case 'revision_changed':
      return t('liveControl.problem.revisionChanged')
    case 'outcome_unknown':
      return t('liveControl.problem.outcomeUnknown')
    case 'lease_lost':
      return t('liveControl.problem.leaseLost')
    case 'held_elsewhere':
      return t('liveControl.problem.heldElsewhere')
    case 'binding_stale':
      return t('liveControl.problem.bindingStale')
    case 'not_granted':
      return t('liveControl.problem.notGranted')
    case 'pane_busy':
      return t('liveControl.problem.paneBusy')
    case 'rate_limited':
      return t('liveControl.problem.rateLimited')
    case 'unavailable':
      return t('liveControl.problem.unavailable')
    case 'failed':
      return t('liveControl.problem.failed')
  }
}

function unavailableCopy(kind: LiveUnavailable, t: TFunction<'terminal'>): string {
  switch (kind) {
    case 'needs_grant':
      return t('liveControl.unavailable.needsGrant')
    case 'not_in_tmux':
      return t('liveControl.unavailable.notInTmux')
    case 'provider_unsupported':
      return t('liveControl.unavailable.providerUnsupported')
    case 'agent_changed':
      return t('liveControl.unavailable.agentChanged')
    case 'host_not_ready':
      return t('liveControl.unavailable.hostNotReady')
    case 'other':
      return t('liveControl.unavailable.other')
  }
}

/**
 * Connect live: the screen of an agent running in a tmux pane on the desktop,
 * and — for a device granted input — a way to type into it. Disconnecting (or
 * leaving) releases this phone's lease; the agent keeps running.
 */
export default function LiveControlScreen() {
  const { t } = useTranslation(['terminal', 'common'])
  const theme = useTheme()
  const styles = useMemo(() => makeStyles(theme), [theme])
  const { id, server } = useLocalSearchParams<{ id: string; server?: string }>()
  const fallbackServerId = useServersStore((s) => s.activeServerIds[0])
  const serverId = server || fallbackServerId || ''
  const deviceId = useServersStore((s) => s.servers[serverId]?.deviceId)
  const live = useLiveControl(serverId, id ?? '')
  const status = live.status

  // A shell command for the user to run on the computer, not copy.
  // eslint-disable-next-line i18next/no-literal-string
  const grantCommand = `tb-streamer external-control grant --input --session ${id ?? ''} --device ${deviceId ?? '<device-id>'}`

  if (live.load === 'loading') {
    return (
      <SafeAreaView style={styles.center} edges={['bottom']}>
        <ActivityIndicator color={theme.text.secondary} />
      </SafeAreaView>
    )
  }

  if (live.load !== 'ready' || !status) {
    const message = live.load === 'unsupported' ? t('liveControl.unsupported') : t('liveControl.loadFailed')
    return (
      <SafeAreaView style={styles.center} edges={['bottom']}>
        <Text style={styles.body}>{message}</Text>
        <Pressable style={styles.secondary} onPress={() => void live.refreshStatus()} accessibilityRole="button">
          <Text style={styles.secondaryText}>{t('common:button.retry')}</Text>
        </Pressable>
      </SafeAreaView>
    )
  }

  if (!status.canView) {
    const kind = liveUnavailableFor(status.reason)
    return (
      <SafeAreaView style={styles.center} edges={['bottom']} testID="live-unavailable">
        <WarningCircle size={28} color={theme.text.secondary} />
        <Text style={styles.body}>{unavailableCopy(kind, t)}</Text>
        {kind === 'needs_grant' ? (
          <Text style={styles.command} selectable testID="live-grant-command">
            {grantCommand}
          </Text>
        ) : null}
        <Pressable style={styles.secondary} onPress={() => void live.refreshStatus()} accessibilityRole="button">
          <Text style={styles.secondaryText}>{t('common:button.retry')}</Text>
        </Pressable>
      </SafeAreaView>
    )
  }

  const heldElsewhere = status.lease === 'held_by_other' && !live.connected
  let footer: React.ReactNode
  if (!status.canType) {
    footer = (
      <View style={styles.notice}>
        <Text style={styles.noticeText}>{t('liveControl.viewOnly')}</Text>
        <Text style={styles.command} selectable>{grantCommand}</Text>
      </View>
    )
  } else if (live.connected) {
    footer = (
      <LiveControlBar
        keys={status.keys}
        busy={live.sending}
        onSendText={live.sendText}
        onKey={(key) => void live.sendKey(key)}
      />
    )
  } else {
    footer = (
      <View style={styles.notice}>
        <Text style={styles.noticeText}>
          {heldElsewhere ? t('liveControl.problem.heldElsewhere') : t('liveControl.intro')}
        </Text>
      </View>
    )
  }

  const connectLabel = live.connected ? t('liveControl.disconnect') : t('liveControl.connect')

  return (
    <SafeAreaView style={styles.root} edges={['bottom']}>
      <KeyboardAvoidingView
        style={styles.root}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
      >
        <View style={styles.header}>
          <View style={styles.headerText}>
            <Text style={styles.state} testID="live-state">
              {live.connected ? t('liveControl.connected') : t('liveControl.viewing')}
            </Text>
            <Text style={styles.caption}>{t('liveControl.desktopWarning')}</Text>
          </View>
          {status.canType ? (
            <Pressable
              testID="live-connect-toggle"
              style={[styles.toggle, (live.connecting || heldElsewhere) && styles.disabled]}
              disabled={live.connecting || heldElsewhere}
              onPress={() => void (live.connected ? live.disconnect() : live.connect())}
              accessibilityRole="button"
              accessibilityLabel={connectLabel}
            >
              {live.connected ? (
                <Plugs size={16} color={theme.text.onAccent} />
              ) : (
                <PlugsConnected size={16} color={theme.text.onAccent} />
              )}
              <Text style={styles.toggleText}>{connectLabel}</Text>
            </Pressable>
          ) : null}
        </View>
        {live.problem ? (
          <Pressable style={styles.problem} onPress={live.dismissProblem} accessibilityRole="alert" testID="live-problem">
            <Text style={styles.problemText}>{problemCopy(live.problem, t)}</Text>
          </Pressable>
        ) : null}
        {status.paneInMode ? <Text style={styles.caption}>{t('liveControl.problem.paneBusy')}</Text> : null}
        <View style={styles.screen}>
          <LiveScreenView lines={live.screen?.lines ?? []} truncated={live.screen?.truncated} />
        </View>
        <View style={styles.footer}>{footer}</View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.bg.primary },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md, padding: spacing.xl, backgroundColor: theme.bg.primary },
    header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
    headerText: { flex: 1, gap: 2 },
    state: { color: theme.text.primary, fontSize: font.base, fontWeight: '600' },
    caption: { color: theme.text.secondary, fontSize: font.xs, paddingHorizontal: spacing.lg },
    body: { color: theme.text.primary, fontSize: font.base, textAlign: 'center' },
    command: { color: theme.text.primary, fontFamily: 'monospace', fontSize: font.xs, backgroundColor: theme.bg.secondary, padding: spacing.sm, borderRadius: 6 },
    toggle: { flexDirection: 'row', alignItems: 'center', gap: spacing.xs, backgroundColor: theme.text.accent, borderRadius: 8, minHeight: MIN_TOUCH_TARGET, paddingHorizontal: spacing.md },
    toggleText: { color: theme.text.onAccent, fontSize: font.sm, fontWeight: '600' },
    secondary: { minHeight: MIN_TOUCH_TARGET, justifyContent: 'center', paddingHorizontal: spacing.lg },
    secondaryText: { color: theme.text.accent, fontSize: font.base, fontWeight: '600' },
    problem: { marginHorizontal: spacing.lg, padding: spacing.sm, borderRadius: 6, backgroundColor: theme.bg.secondary, borderColor: theme.text.warning, borderWidth: StyleSheet.hairlineWidth },
    problemText: { color: theme.text.warning, fontSize: font.sm },
    screen: { flex: 1, paddingHorizontal: spacing.lg, paddingVertical: spacing.sm },
    footer: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
    notice: { gap: spacing.sm, paddingVertical: spacing.sm },
    noticeText: { color: theme.text.secondary, fontSize: font.sm },
    disabled: { opacity: 0.45 },
  })
}
