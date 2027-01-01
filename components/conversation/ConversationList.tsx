import React, { useCallback, useMemo, useRef } from 'react'
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  RefreshControl,
  ActivityIndicator,
  FlatList,
} from 'react-native'
import Animated, {
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated'
import { SearchInput } from '@/components/shared/SearchInput'
import { useRouter } from 'expo-router'
import { useTranslation } from 'react-i18next'
import { LoadingOverlay } from '@/components/ui/LoadingOverlay'
import { EmptyState } from '@/components/ui/EmptyState'
import { KeyboardDismissOverlay } from '@/components/ui/KeyboardDismissOverlay'
import { SearchingAnimation } from '@/components/ui/SearchingAnimation'
import { SkeletonBox } from '@/components/ui/Skeleton'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { useServersStore } from '@/stores/servers'
import { useSettingsStore } from '@/stores/settings'
import { useNavLockStore } from '@/stores/navLock'
import { conversationTier } from '@/lib/externalSession'
import { ConversationListItem } from '@/components/sessions/shared/ConversationListItem'
import { SwipeableRow } from '@/components/sessions/shared/SwipeableRow'
import { useConversationSwipe } from '@/hooks/useConversationSwipe'
import type { MultiConversation } from '@/types/api'
import { conversationHref } from '@/lib/conversationHref'
import { openSearchTerm } from '@/components/sessions/shared/MessagePreview'
import { useTextDirectionStyle } from '@/lib/rtl'

const CONV_SKELETON_KEYS = Array.from({ length: 12 }, (_, i) => `conv-sk-${i}`)

function ConversationRowSkeleton() {
  const theme = useTheme()
  const styles = makeStyles(theme)
  return (
    <View style={styles.skeletonRow}>
      <SkeletonBox height={16} width="70%" borderRadius={radius.sm} />
      <SkeletonBox height={12} width="92%" borderRadius={radius.sm} style={styles.skLine} />
      <SkeletonBox height={10} width={120} borderRadius={radius.sm} style={styles.skLine} />
    </View>
  )
}

interface RowProps {
  conversation: MultiConversation
  activeServerCount: number
  siblings: readonly string[]
  highlight?: string
}

const ConversationRow = React.memo(function ConversationRow({
  conversation: c,
  activeServerCount,
  siblings,
  highlight,
}: RowProps) {
  const router = useRouter()
  const legacyPreview = useSettingsStore((s) => s.historyMessageDisplay)
  const pathMode = useSettingsStore((s) => s.rowPathDisplay)
  const serverIndicator = useSettingsStore((s) => s.rowServerIndicator)
  const chipVariant = useSettingsStore((s) => s.rowServerChipVariant)
  const serverColor = useServersStore((s) => (c.serverId ? s.servers[c.serverId]?.color : undefined))
  const swipe = useConversationSwipe(c, c.title)

  return (
    <SwipeableRow leading={swipe.leading} trailing={swipe.trailing} compact>
    <ConversationListItem
      testID={`conversation-row-${c.id}`}
      title={c.title}
      path={c.projectPath}
      siblings={siblings}
      timestamp={c.lastMessage?.timestamp ?? c.lastActivity}
      messageCount={c.messageCount}
      branch={c.branch}
      firstMessage={c.firstMessage}
      lastMessage={c.lastMessage}
      preview={c.preview}
      matches={c.matches}
      tier={conversationTier(c)}
      serverLabel={c.serverLabel}
      serverColor={serverColor}
      activeServerCount={activeServerCount}
      previewMode={legacyPreview === 'last' ? 'last' : 'first'}
      pathDisplayMode={pathMode}
      showServer={serverIndicator}
      serverChipVariant={chipVariant}
      highlight={highlight}
      onPress={() => {
        useNavLockStore.getState().lock()
        router.push(conversationHref(c.id, c.serverId, openSearchTerm(highlight, c.matches)))
      }}
    />
    </SwipeableRow>
  )
})

interface Props {
  conversations: MultiConversation[]
  onRefresh: () => void
  refreshing: boolean
  onEndReached: () => void
  searchQuery: string
  onSearchChange: (q: string) => void
  searchOpen?: boolean
  /** The server has not answered this query yet. */
  searchPending?: boolean
  /** First page still loading — show skeleton rows. */
  isLoadingInitial?: boolean
  isFetchingNextPage?: boolean
  headerRight?: React.ReactNode
  loadingProgress?: { loaded: number; total: number; isCounting: boolean } | null
}

function Separator() {
  const theme = useTheme()
  const styles = makeStyles(theme)
  return <View style={styles.separator} />
}

export function ConversationList({
  conversations,
  onRefresh,
  refreshing,
  onEndReached,
  searchQuery,
  onSearchChange,
  searchOpen = true,
  searchPending = false,
  isLoadingInitial = false,
  isFetchingNextPage = false,
  headerRight,
  loadingProgress = null,
}: Props) {
  const { t } = useTranslation(['conversation', 'common'])
  const { t: tSessions } = useTranslation('sessions')
  const theme = useTheme()
  const styles = makeStyles(theme)
  const searchDirection = useTextDirectionStyle()
  const activeServerCount = useServersStore((s) => s.activeServerIds.length)
  const skeletonMode = isLoadingInitial
  const listData: (MultiConversation | string)[] = skeletonMode ? [...CONV_SKELETON_KEYS] : conversations
  const siblings = useMemo(
    () => conversations.map((c) => c.projectPath).filter(Boolean),
    [conversations],
  )
  const listRef = useRef<FlatList>(null)
  const prevScrollY = useSharedValue(0)
  const showTopVal = useSharedValue(0)
  const showBottomVal = useSharedValue(0)

  const topBtnStyle = useAnimatedStyle(() => ({
    opacity: withTiming(showTopVal.value, { duration: 220 }),
    pointerEvents: showTopVal.value > 0 ? 'auto' : 'none',
  }))
  const bottomBtnStyle = useAnimatedStyle(() => ({
    opacity: withTiming(showBottomVal.value, { duration: 220 }),
    pointerEvents: showBottomVal.value > 0 ? 'auto' : 'none',
  }))

  const handleScroll = useAnimatedScrollHandler((e) => {
    const { layoutMeasurement, contentOffset, contentSize } = e
    const y = contentOffset.y
    const scrollingUp = y < prevScrollY.value
    prevScrollY.value = y
    const distanceFromBottom = contentSize.height - y - layoutMeasurement.height
    showTopVal.value = !scrollingUp && y > 120 ? 1 : 0
    showBottomVal.value = scrollingUp && distanceFromBottom > 120 ? 1 : 0
  })

  const keyExtractor = useCallback(
    (item: MultiConversation | string) =>
      typeof item === 'string' ? item : `conversation:${item.serverId}::${item.id}`,
    [],
  )

  const renderItem = useCallback(
    ({ item }: { item: MultiConversation | string }) =>
      typeof item === 'string' ? (
        <ConversationRowSkeleton />
      ) : (
        <ConversationRow
          conversation={item}
          activeServerCount={activeServerCount}
          siblings={siblings}
          highlight={searchQuery}
        />
      ),
    [activeServerCount, siblings, searchQuery],
  )

  const refreshControl = useMemo(
    () => (
      <RefreshControl
        refreshing={refreshing}
        onRefresh={onRefresh}
        tintColor={theme.text.secondary}
      />
    ),
    [refreshing, onRefresh, theme],
  )

  const noResults = searchQuery ? (
    <EmptyState title={tSessions('list.noResults')} subtitle={tSessions('list.noResultsSubtitle', { query: searchQuery })} />
  ) : undefined

  return (
    <View style={styles.container}>
      {searchOpen ? (
        <View style={styles.searchBar}>
          <SearchInput
            containerStyle={styles.searchInputWrap}
            style={[styles.searchInput, searchDirection]}
            value={searchQuery}
            onChangeText={onSearchChange}
            placeholder={t('list.searchPlaceholder')}
            placeholderTextColor={theme.text.secondary}
            autoFocus
            returnKeyType="search"
          />
          {headerRight}
        </View>
      ) : null}

      <LoadingOverlay
        visible={!!loadingProgress}
        loaded={loadingProgress?.loaded ?? 0}
        total={loadingProgress?.total ?? 0}
        done={!loadingProgress}
        progressLabel="conversations"
      />

      <View style={styles.container}>
        <Animated.FlatList
          ref={listRef}
          ListEmptyComponent={searchPending ? <SearchingAnimation /> : noResults}
          data={listData}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          onEndReached={skeletonMode ? undefined : onEndReached}
          onEndReachedThreshold={0.35}
          refreshControl={refreshControl}
          onScroll={handleScroll}
          scrollEventThrottle={100}
          ItemSeparatorComponent={Separator}
          ListFooterComponent={
            isFetchingNextPage && !skeletonMode ? (
              <View style={styles.listFooter}>
                <ActivityIndicator color={theme.text.secondary} />
                <Text style={styles.listFooterText}>{t('list.loadingMore')}</Text>
              </View>
            ) : undefined
          }
        />
        {searchOpen ? <KeyboardDismissOverlay /> : null}
      </View>

      <Animated.View style={[styles.scrollBtn, styles.scrollBtnTop, topBtnStyle]} pointerEvents="box-none">
        <TouchableOpacity
          onPress={() => listRef.current?.scrollToOffset({ offset: 0, animated: true })}
          accessibilityLabel={t('common:nav.scrollToTop')}
          style={styles.scrollBtnInner}
        >
          <Text style={styles.scrollBtnText}>{t('common:nav.top')}</Text>
        </TouchableOpacity>
      </Animated.View>

      <Animated.View style={[styles.scrollBtn, styles.scrollBtnBottom, bottomBtnStyle]} pointerEvents="box-none">
        <TouchableOpacity
          onPress={() => listRef.current?.scrollToEnd({ animated: true })}
          accessibilityLabel={t('common:nav.scrollToBottom')}
          style={styles.scrollBtnInner}
        >
          <Text style={styles.scrollBtnText}>{t('common:nav.bottom')}</Text>
        </TouchableOpacity>
      </Animated.View>
    </View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    container: { flex: 1 },
    skLine: { marginTop: spacing.xs },
    listFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.sm,
      paddingVertical: spacing.lg,
    },
    listFooterText: {
      color: theme.text.secondary,
      fontSize: font.sm,
    },
    searchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.bg.card,
      borderRadius: radius.md,
      margin: spacing.md,
      paddingHorizontal: spacing.md,
      borderWidth: 1,
      borderColor: theme.border,
      minHeight: 44,
    },
    searchInputWrap: {
      flex: 1,
    },
    searchInput: {
      color: theme.text.primary,
      fontSize: font.base,
      paddingVertical: spacing.sm,
    },
    skeletonRow: {
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.md,
      minHeight: 64,
      gap: spacing.xs,
    },
    separator: {
      height: 1,
      backgroundColor: theme.border,
      marginHorizontal: spacing.md,
    },
    scrollBtn: {
      position: 'absolute',
      alignSelf: 'center',
    },
    scrollBtnTop: {
      top: spacing.md,
    },
    scrollBtnBottom: {
      bottom: spacing.md,
    },
    scrollBtnInner: {
      backgroundColor: 'rgba(31, 111, 235, 0.14)',
      borderRadius: 20,
      borderWidth: 1,
      borderColor: 'rgba(88, 166, 255, 0.2)',
      paddingHorizontal: 14,
      paddingVertical: 6,
    },
    scrollBtnText: {
      color: 'rgba(230, 237, 243, 0.6)',
      fontSize: 12,
      fontWeight: '500',
    },
  })
}
