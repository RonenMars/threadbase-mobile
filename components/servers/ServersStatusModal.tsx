import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Modal,
  Pressable,
  ScrollView,
  RefreshControl,
  Animated,
  Easing,
} from 'react-native'
import { useRouter } from 'expo-router'
import { Cloud, DotsThreeVertical, Trash, PencilSimple, ArrowsClockwise, Key } from 'phosphor-react-native'
import { useTranslation } from 'react-i18next'
import { DialogScope } from '@/components/dialogs/DialogScope'
import { useDialog } from '@/hooks/useDialog'
import { useModalTransition } from '@/hooks/useModalTransition'
import { wsManager, type WsPermanentError } from '@/services/ws-client'
import {
  wsPermanentErrorMessage,
  wsPermanentErrorStatusLabel,
} from '@/components/servers/wsPermanentErrorMessage'
import { useServersStore } from '@/stores/servers'
import { useServerFetchStatusStore, type ServerFetchStatusEntry } from '@/stores/serverFetchStatus'
import { ServerEditModal } from '@/components/servers/ServerEditModal'
import { ServerErrorModal } from '@/components/servers/ServerErrorModal'
import { sameDialogServer } from '@/lib/dialogServer'
import { safeHostname } from '@/lib/serverUrl'
import { AddServerButton } from '@/components/servers/AddServerButton'
import { type Theme, font, radius, spacing } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { ltrContentStyle, textDirectionStyle, useAppDirection, useDirectionStyle } from '@/lib/rtl'
import { removeServerAndUnregisterPush } from '@/services/server-removal'
import { webModalWidth } from '@/lib/webModal'

interface Props {
  visible: boolean
  onClose: () => void
  onDismiss?: () => void
  onRetrySessions?: (serverId: string) => void
}

type WSStatus = 'connecting' | 'connected' | 'disconnected'

function useServerStatuses(serverIds: string[]) {
  const [statuses, setStatuses] = useState<Record<string, WSStatus>>(() => {
    const init: Record<string, WSStatus> = {}
    for (const id of serverIds) init[id] = wsManager.status(id)
    return init
  })

  useEffect(() => {
    queueMicrotask(() => {
      setStatuses((prev) => {
        const next = { ...prev }
        for (const id of serverIds) next[id] = wsManager.status(id)
        return next
      })
    })

    const unsub = wsManager.onAnyStatusChange((serverId, s) => {
      setStatuses((prev) => ({ ...prev, [serverId]: s }))
    })
    return unsub
  }, [serverIds])

  return statuses
}

function StatusRow({
  label,
  url,
  status,
  lastError,
  fetchStatus,
  isRefreshing,
  isMenuOpen,
  onRefresh,
  onOpenMenu,
  onViewError,
  theme,
}: {
  label: string
  url: string
  status: WSStatus
  lastError: WsPermanentError | null
  fetchStatus?: ServerFetchStatusEntry
  isRefreshing: boolean
  isMenuOpen: boolean
  onRefresh: () => void
  onOpenMenu: () => void
  /** Set only when there is an error to show; opens ServerErrorModal. */
  onViewError?: () => void
  theme: Theme
}) {
  const { t } = useTranslation('servers')
  const styles = makeStyles(theme)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const animValue = useMemo(() => new Animated.Value(0), [])
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const rotate = useMemo(() => animValue.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }), [])
  const spinLoop = useRef<Animated.CompositeAnimation | null>(null)
  const [errorHeight, setErrorHeight] = useState<number | null>(null)
  const [statusWidth, setStatusWidth] = useState<number | null>(null)

  useEffect(() => {
    if (isRefreshing) {
      animValue.setValue(0)
      spinLoop.current = Animated.loop(
        Animated.timing(animValue, {
          toValue: 1,
          duration: 800,
          easing: Easing.linear,
          useNativeDriver: true,
          isInteraction: false,
        })
      )
      spinLoop.current.start()
    } else {
      spinLoop.current?.stop()
      animValue.setValue(0)
    }
  }, [isRefreshing, animValue])

  const fetchFailed = fetchStatus?.status === 'error'
  const lastErrorText = wsPermanentErrorMessage(lastError, t)

  const isConnected = status === 'connected'
  const isConnecting = status === 'connecting'

  const healthy = isConnected && !fetchFailed && lastError === null
  const dotColor = healthy
    ? theme.status.running
    : isConnecting && !fetchFailed && lastError === null
      ? theme.status.waiting
      : theme.status.failed

  let statusLabel: string
  if (fetchFailed && !isConnected) statusLabel = t('status.unreachable')
  else if (fetchFailed) statusLabel = t('status.fetchFailed')
  else if (lastError) statusLabel = wsPermanentErrorStatusLabel(lastError, t)
  else if (isConnected) statusLabel = t('status.connected')
  else if (isConnecting) statusLabel = t('status.connecting')
  else statusLabel = t('status.disconnected')

  return (
    <View style={styles.row}>
      <TouchableOpacity
        style={styles.rowLeft}
        onPress={onViewError}
        disabled={!onViewError}
        accessibilityLabel={onViewError ? t('card.viewError') : undefined}
        testID={onViewError ? `status-row-view-error-${url}` : undefined}
      >
        <Text style={[styles.serverLabel, ltrContentStyle]} numberOfLines={1}>{label}</Text>
        <Text style={[styles.serverUrl, ltrContentStyle]} numberOfLines={1}>{url}</Text>
        {((fetchFailed && fetchStatus?.error) || lastErrorText) ? (
          isRefreshing
            ? <View style={[styles.skeletonBar, { width: '80%', marginTop: 2, height: errorHeight ?? 14 }]} />
            : (
              // Stays clamped at 2 lines on purpose: one CleartextBlockedError
              // runs 8 lines and would push every other server off screen. The
              // full text lives one tap away in ServerErrorModal.
              <Text
                style={[styles.errorDetail, ltrContentStyle]}
                numberOfLines={2}
                onLayout={(e) => setErrorHeight(e.nativeEvent.layout.height)}
              >
                {fetchStatus?.error ?? lastErrorText}
              </Text>
            )
        ) : null}
      </TouchableOpacity>
      <View style={styles.rowRight}>
        <TouchableOpacity onPress={onRefresh} disabled={isRefreshing} hitSlop={8} style={styles.refreshIcon}>
          <Animated.View style={[styles.refreshIconInner, { transform: [{ rotate }] }]}>
            <ArrowsClockwise size={14} color={theme.text.primary} />
          </Animated.View>
        </TouchableOpacity>
        {isRefreshing ? (
          <View style={[styles.skeletonBar, { width: statusWidth ?? 40 }]} />
        ) : (
          <TouchableOpacity
            style={styles.statusGroup}
            onLayout={(e) => setStatusWidth(e.nativeEvent.layout.width)}
            onPress={onViewError}
            disabled={!onViewError}
            accessibilityLabel={onViewError ? t('card.viewError') : undefined}
            testID={onViewError ? `status-label-view-error-${url}` : undefined}
          >
            <View style={[styles.statusDot, { backgroundColor: dotColor }]} />
            <Text style={[styles.statusText, { color: dotColor }]}>{statusLabel}</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          onPress={onOpenMenu}
          hitSlop={8}
          style={[styles.dotsBtn, isMenuOpen && styles.dotsBtnActive]}
          accessibilityLabel={t('statusModal.optionsLabel')}
          testID="server-row-dots-btn"
        >
          <DotsThreeVertical size={18} color={theme.text.secondary} weight="bold" />
        </TouchableOpacity>
      </View>
    </View>
  )
}

interface ServerMenuModalProps {
  visible: boolean
  onDismiss: (dismissed: boolean) => void
  serverLabel: string
  onClose: () => void
  onRefresh: () => void
  onEdit: () => void
  onForget: (() => void) | null
  onDelete: () => void
}

function ServerMenuModal({ visible, onDismiss, serverLabel, onClose, onRefresh, onEdit, onForget, onDelete }: ServerMenuModalProps) {
  const theme = useTheme()
  const styles = makeStyles(theme)
  const directionStyle = useDirectionStyle()
  const { direction } = useAppDirection()
  const copyStyle = textDirectionStyle(direction)
  const { t } = useTranslation('servers')

  const transition = useModalTransition(visible, onDismiss)
  return (
    <Modal
      {...transition}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      {/* Pressable is accessible by default, which makes iOS fold the whole subtree into one VoiceOver element. */}
      <Pressable style={[styles.dropBackdrop, directionStyle]} onPress={onClose} accessible={false}>
        <Pressable style={styles.dropSheet} onPress={() => {}} accessible={false}>
          <Text style={[styles.dropTitle, ltrContentStyle]} numberOfLines={1}>{serverLabel}</Text>
          <View style={styles.dropDivider} />
          <TouchableOpacity style={styles.dropItem} onPress={onEdit}>
            <PencilSimple size={16} color={theme.text.accent} />
            <Text style={[styles.dropItemText, copyStyle, { color: theme.text.accent }]}>{t('statusModal.menuEdit')}</Text>
          </TouchableOpacity>
          <View style={styles.dropDivider} />
          <TouchableOpacity style={styles.dropItem} onPress={onRefresh}>
            <ArrowsClockwise size={16} color={theme.text.secondary} />
            <Text style={[styles.dropItemText, copyStyle]}>{t('statusModal.menuRefresh')}</Text>
          </TouchableOpacity>
          <View style={styles.dropDivider} />
          {onForget ? (
            <>
              <TouchableOpacity style={styles.dropItem} onPress={onForget}>
                <Key size={16} color={theme.text.secondary} />
                <Text style={[styles.dropItemText, copyStyle]}>{t('statusModal.menuForget')}</Text>
              </TouchableOpacity>
              <View style={styles.dropDivider} />
            </>
          ) : null}
          <TouchableOpacity style={styles.dropItem} onPress={onDelete}>
            <Trash size={16} color={theme.text.danger} />
            <Text style={[styles.dropItemText, copyStyle, { color: theme.text.danger }]}>{t('statusModal.menuDelete')}</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  )
}

export function ServersStatusModal({ visible, onClose, onDismiss, onRetrySessions }: Props) {
  const { t } = useTranslation('servers')
  const theme = useTheme()
  const styles = makeStyles(theme)
  const directionStyle = useDirectionStyle()
  const { direction } = useAppDirection()
  const copyStyle = textDirectionStyle(direction)
  const router = useRouter()
  const { servers, activeServerIds, refreshServerInfo, forgetDevice } = useServersStore()
  const statuses = useServerStatuses(activeServerIds)
  const fetchStatuses = useServerFetchStatusStore((s) => s.statuses)
  const [editServerId, setEditServerId] = useState<string | null | 'new'>(null)
  const [errorServerId, setErrorServerId] = useState<string | null>(null)
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(new Set())
  const [isPullRefreshing, setIsPullRefreshing] = useState(false)
  const [openMenuId, setOpenMenuId] = useState<string | null>(null)

  const scope = useId()
  const dialog = useDialog(visible ? scope : undefined, scope)
  const afterMenu = useRef<(() => void) | null>(null)

  const menuServer = openMenuId ? servers[openMenuId] : null
  const modalTitle = activeServerIds.length === 1 ? t('statusModal.titleSingle') : t('statusModal.titleMultiple')

  // The menu has its own native controller. Wait for it to leave before
  // opening the editor or showing an inline confirmation in the status sheet.
  const closeMenuThen = (action: (id: string) => void) => {
    if (!openMenuId || !menuServer || afterMenu.current) return
    afterMenu.current = () => {
      const current = useServersStore.getState().servers[openMenuId]
      if (dialog.isCurrent() && sameDialogServer(menuServer, current)) action(openMenuId)
    }
    setOpenMenuId(null)
  }

  const confirmServerAction = async (serverId: string, action: 'remove' | 'forget') => {
    const server = useServersStore.getState().servers[serverId]
    if (!server || (action === 'forget' && !server.serverPublicKey)) return
    const name = server.label || server.url
    const accepted = await dialog.confirm({
      title: action === 'remove' ? t('dialog.removeTitle') : t('dialog.forgetTitle'),
      message: action === 'remove' ? t('dialog.removeMessage', { server: name }) : t('dialog.forgetMessage', { server: name }),
      confirmLabel: action === 'remove' ? t('dialog.removeConfirm') : t('dialog.forgetConfirm'),
      destructive: true,
      dedupeKey: `${action}:${serverId}`,
    })
    const stillCurrent = () => dialog.isCurrent() &&
      sameDialogServer(server, useServersStore.getState().servers[serverId])
    if (!accepted || !stillCurrent()) return
    if (action === 'forget') {
      await forgetDevice(serverId)
      return
    }
    await removeServerAndUnregisterPush(serverId, stillCurrent)
    if (useServersStore.getState().activeServerIds.length === 0) {
      onClose()
      router.replace('/onboarding')
    }
  }

  const handleRefresh = async (serverId: string) => {
    setRefreshingIds((prev) => new Set(prev).add(serverId))
    try {
      if (fetchStatuses[serverId]?.status === 'error' && onRetrySessions) onRetrySessions(serverId)
      else await refreshServerInfo(serverId)
    } finally {
      setRefreshingIds((prev) => { const n = new Set(prev); n.delete(serverId); return n })
    }
  }

  const handlePullRefresh = async () => {
    setIsPullRefreshing(true)
    await Promise.all(activeServerIds.map((id) => refreshServerInfo(id)))
    setIsPullRefreshing(false)
  }

  return (
    <DialogScope
      scope={scope}
      visible={visible}
      onDismiss={onDismiss}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <Pressable style={[styles.backdrop, directionStyle]} onPress={onClose} accessible={false}>
        <Pressable style={styles.sheet} onPress={() => {}} accessible={false}>
          <View style={styles.header}>
            <Cloud size={18} color={theme.text.secondary} weight="regular" />
          <Text style={[styles.title, copyStyle]}>
              {modalTitle}
            </Text>
            {activeServerIds.length > 3 ? (
              <View style={styles.counterBadge}>
                <Text style={[styles.counterText, ltrContentStyle]}>{activeServerIds.length}</Text>
              </View>
            ) : null}
            <TouchableOpacity onPress={onClose} hitSlop={8} style={styles.iconBtn}>
              <Text style={[styles.closeText, copyStyle]}>{t('statusModal.close')}</Text>
            </TouchableOpacity>
          </View>

          <ScrollView
            style={styles.scrollView}
            contentContainerStyle={styles.scrollContent}
            refreshControl={
              <RefreshControl
                refreshing={isPullRefreshing}
                onRefresh={handlePullRefresh}
                tintColor={theme.text.secondary}
              />
            }
          >
            {activeServerIds.length === 0 ? (
              <AddServerButton onPress={() => { onClose(); router.push('/settings') }} />
            ) : (
              <>
                {activeServerIds.map((id) => {
                  const server = servers[id]
                  if (!server) return null
                  return (
                    <StatusRow
                      key={id}
                      label={server.label || safeHostname(server.url)}
                      url={server.url}
                      status={statuses[id] ?? 'disconnected'}
                      lastError={wsManager.lastError(id)}
                      fetchStatus={fetchStatuses[id]}
                      isRefreshing={refreshingIds.has(id)}
                      isMenuOpen={openMenuId === id}
                      onRefresh={() => handleRefresh(id)}
                      onOpenMenu={() => setOpenMenuId(id)}
                      onViewError={
                        server.connectionError || fetchStatuses[id]?.error || wsManager.lastError(id)
                          ? () => setErrorServerId(id)
                          : undefined
                      }
                      theme={theme}
                    />
                  )
                })}
                <AddServerButton onPress={() => setEditServerId('new')} />
              </>
            )}
          </ScrollView>
        </Pressable>
      </Pressable>

      {/* Nested inside this Modal so it layers on top on iOS */}
      <ServerMenuModal
        visible={visible && openMenuId !== null && !!menuServer}
        onDismiss={dismissed => {
          const next = afterMenu.current
          afterMenu.current = null
          if (dismissed) next?.()
        }}
        serverLabel={menuServer ? (menuServer.label || safeHostname(menuServer.url)) : ''}
        onClose={() => setOpenMenuId(null)}
        onRefresh={() => { const id = openMenuId!; setOpenMenuId(null); handleRefresh(id) }}
        onEdit={() => closeMenuThen(setEditServerId)}
        onForget={menuServer?.serverPublicKey ? () => closeMenuThen(id => confirmServerAction(id, 'forget')) : null}
        onDelete={() => closeMenuThen(id => confirmServerAction(id, 'remove'))}
      />
      <ServerEditModal
        visible={visible && editServerId !== null}
        serverId={editServerId === 'new' ? null : editServerId}
        onClose={() => setEditServerId(null)}
      />
      <ServerErrorModal
        visible={visible && errorServerId !== null}
        server={errorServerId ? servers[errorServerId] ?? null : null}
        onClose={() => setErrorServerId(null)}
      />
    </DialogScope>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.55)',
      justifyContent: 'flex-end',
      paddingBottom: 40,
      paddingHorizontal: spacing.md,
    },
    sheet: {
      ...webModalWidth,
      backgroundColor: theme.bg.secondary,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.border,
      padding: spacing.md,
      gap: spacing.sm,
      maxHeight: '75%',
    },
    scrollView: {
      flexGrow: 0,
    },
    scrollContent: {
      gap: spacing.sm,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingBottom: spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.border,
    },
    title: {
      flex: 1,
      color: theme.text.primary,
      fontSize: font.base,
      fontWeight: '600',
    },
    iconBtn: { padding: spacing.xs },
    closeText: { color: theme.text.secondary, fontSize: font.base },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: spacing.sm,
      gap: spacing.sm,
    },
    rowLeft: { flex: 1, gap: 2 },
    serverLabel: {
      color: theme.text.primary,
      fontSize: font.base,
      fontWeight: '500',
    },
    serverUrl: {
      color: theme.text.secondary,
      fontSize: font.xs,
    },
    errorDetail: {
      color: theme.status.failed,
      fontSize: font.xs,
      marginTop: 2,
    },
    rowRight: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    refreshIcon: {
      width: 14,
      height: 14,
      marginEnd: spacing.md,
      alignItems: 'center',
      justifyContent: 'center',
    },
    refreshIconInner: {
      width: 14,
      height: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    statusDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
    },
    statusText: {
      fontSize: font.xs,
      fontWeight: '500',
    },
    dotsBtn: {
      width: 28,
      height: 28,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: radius.sm,
    },
    dotsBtnActive: {
      backgroundColor: theme.bg.card,
    },
    statusGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.xs,
    },
    skeletonBar: {
      height: 8,
      borderRadius: 4,
      backgroundColor: theme.border,
      opacity: 0.6,
    },
    counterBadge: {
      backgroundColor: theme.bg.card,
      borderRadius: radius.sm,
      borderWidth: 1,
      borderColor: theme.border,
      paddingHorizontal: spacing.xs,
      paddingVertical: 2,
    },
    counterText: {
      color: theme.text.secondary,
      fontSize: font.xs,
      fontWeight: '600',
    },
    dropBackdrop: {
      flex: 1,
      // Stronger scrim under glass so the modal beneath is occluded and the
      // stacked menu stays readable.
      backgroundColor: 'rgba(0,0,0,0.7)',
      justifyContent: 'flex-end',
      paddingBottom: 40,
      paddingHorizontal: spacing.md,
    },
    dropSheet: {
      ...webModalWidth,
      // A stacked popup must be opaque — a translucent menu over the (also
      // translucent) Servers Status modal lets text bleed through. Use a solid
      // dark surface under glass instead of the see-through bg.card token.
      backgroundColor: theme.bg.card,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: theme.border,
      overflow: 'hidden',
    },
    dropTitle: {
      color: theme.text.secondary,
      fontSize: font.sm,
      fontWeight: '500',
      paddingVertical: spacing.sm,
      paddingHorizontal: spacing.md,
    },
    dropDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: theme.border,
    },
    dropItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.md,
    },
    dropItemText: {
      color: theme.text.primary,
      fontSize: font.base,
      fontWeight: '500',
    },
  })
}
