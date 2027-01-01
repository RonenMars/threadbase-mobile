import { useCallback } from 'react'
import { View } from 'react-native'
import { useRouter } from 'expo-router'
import { useTranslation } from 'react-i18next'
import * as Haptics from 'expo-haptics'
import { useSessionRowActions } from '@/hooks/useSessionRowActions'
import { useServersStore } from '@/stores/servers'
import { useSessionNamesStore } from '@/stores/sessionNames'
import { useSettingsStore } from '@/stores/settings'
import { useNavLockStore } from '@/stores/navLock'
import { SwipeableRow } from '@/components/sessions/shared/SwipeableRow'
import { ConversationListItem } from '@/components/sessions/shared/ConversationListItem'
import { SessionDraftMark } from '@/components/sessions/shared/SessionDraftMark'
import { sessionRowTitle } from '@/components/sessions/shared/rowTitle'
import { conversationHref } from '@/lib/conversationHref'
import { isSplitSelected, useSplitSelectedId } from '@/lib/webModal'
import { useTheme } from '@/contexts/ThemeContext'
import { isExternalSession } from '@/lib/externalSession'
import { deriveSessionPresentation, sessionMessageCount } from '@/lib/sessionPresentation'
import type { MessagePreviewMode } from '@/components/sessions/shared/MessagePreview'
import type { SessionRowProps } from './types'

export function SessionRow({ session, forceServerChip = false }: SessionRowProps) {
  const router = useRouter()
  const theme = useTheme()
  const { t } = useTranslation('sessions')
  const selected = isSplitSelected(useSplitSelectedId(), session)
  const activeServerCount = useServersStore((s) => s.activeServerIds.length)
  const serverColor = useServersStore((s) => s.servers[session.serverId]?.color)
  const storedName = useSessionNamesStore((s) => s.getName(session.serverId, session.id))
  const storedOrigin = useSessionNamesStore((s) => s.getOrigin(session.serverId, session.id))
  const title = sessionRowTitle(session, { name: storedName, origin: storedOrigin })

  const presentation = deriveSessionPresentation(session)
  const isExternal = isExternalSession(session)

  const handlePress = useCallback(() => {
    Haptics.selectionAsync()
    useNavLockStore.getState().lock()
    if (presentation.capabilities.isExternalOnly || isExternal) {
      const convId = session.boundConversationId ?? session.conversationId ?? session.id
      router.push(conversationHref(convId, session.serverId))
      return
    }
    router.push(`/session/${session.id}?server=${session.serverId}`)
  }, [session, presentation.capabilities.isExternalOnly, isExternal, router])

  // Hub rows keep the old reach: the sheet opens only where ending was offered.
  const rowActions = useSessionRowActions(session, title)
  const handleLongPress = presentation.capabilities.canCancel ? rowActions.handleLongPress : undefined

  const rowPreviewModeSetting = useSettingsStore((s) => s.rowPreviewMode)
  const previewMode: MessagePreviewMode = rowPreviewModeSetting === 'off' ? 'none' : rowPreviewModeSetting

  const messageCount = sessionMessageCount(session)
  const messageCountLabel = messageCount > 0 ? t('card.messages', { count: messageCount }) : null
  const activityTimestamp = presentation.activityAt ?? session.completedAt ?? session.startedAt

  return (
    <>
      <View
        style={selected ? { backgroundColor: `${theme.text.accent}1f`, borderStartWidth: 3, borderStartColor: theme.text.accent } : undefined}
        testID={selected ? 'session-row-selected' : undefined}
      >
      <SwipeableRow leading={rowActions.swipe.leading} trailing={rowActions.swipe.trailing} compact>
      <ConversationListItem
        title={title}
        timestamp={activityTimestamp}
        messageCount={messageCount}
        branch={session.branch}
        tier={presentation.tier}
        externalTurnState={presentation.externalTurnState}
        lastOutput={session.lastOutput || null}
        preview={messageCountLabel}
        serverLabel={session.serverLabel}
        serverColor={serverColor}
        activeServerCount={activeServerCount}
        forceServerChip={forceServerChip}
        provider={session.provider}
        density="compact"
        leading="dot"
        previewMode={previewMode}
        onPress={handlePress}
        onLongPress={handleLongPress}
        trailing={<SessionDraftMark serverId={session.serverId} sessionId={session.id} />}
        testID={`session-row-${session.id}`}
      />
      </SwipeableRow>
      </View>
      {rowActions.overlays}
    </>
  )
}
