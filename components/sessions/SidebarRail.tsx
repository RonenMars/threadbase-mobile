import React, { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useTranslation } from 'react-i18next'
import {
  Folder,
  Gear,
  Kanban,
  Lightning,
  MagnifyingGlass,
  Plus,
  Robot,
  SidebarSimple,
  type Icon,
} from 'phosphor-react-native'
import { HeaderBrandMark } from '@/components/shared/HeaderBrandMark'
import { font, spacing } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'

export type SidebarView = 'now' | 'projects' | 'subagents' | 'board'

interface Props {
  activeView: SidebarView
  /** Sessions waiting for an answer, shown on the Now icon. */
  needsYouCount: number
  onExpand: () => void
  onSelectView: (view: SidebarView) => void
  onSearch: () => void
  onNewSession: () => void
  onSettings: () => void
  /** The server status / alerts button, so a failure still shows while collapsed. */
  status?: React.ReactNode
}

/** The collapsed session list on wide web: icons only, each named by a tooltip. */
export function SidebarRail({
  activeView,
  needsYouCount,
  onExpand,
  onSelectView,
  onSearch,
  onNewSession,
  onSettings,
  status,
}: Props) {
  const { t } = useTranslation(['sessions', 'settings'])
  const needsYouLabel = needsYouCount > 0 ? t('hub.activityNeedsYou', { count: needsYouCount }) : undefined
  return (
    <View style={styles.rail} testID="sidebar-rail">
      <HeaderBrandMark />
      <RailButton testID="sidebar-expand-btn" icon={SidebarSimple} label={t('splitPane.expand')} onPress={onExpand} />
      <RailButton testID="rail-new-session" icon={Plus} label={t('fab.newSession')} onPress={onNewSession} />
      <RailButton testID="rail-search" icon={MagnifyingGlass} label={t('search.accessibilityLabel')} onPress={onSearch} />
      <RailDivider />
      <RailButton
        testID="rail-now"
        icon={Lightning}
        label={t('layout.now')}
        active={activeView === 'now'}
        badge={needsYouCount}
        badgeLabel={needsYouLabel}
        onPress={() => onSelectView('now')}
      />
      <RailButton
        testID="rail-projects"
        icon={Folder}
        label={t('layout.projects')}
        active={activeView === 'projects'}
        onPress={() => onSelectView('projects')}
      />
      <RailButton
        testID="rail-subagents"
        icon={Robot}
        label={t('layout.subagents')}
        active={activeView === 'subagents'}
        onPress={() => onSelectView('subagents')}
      />
      <RailButton
        testID="rail-board"
        icon={Kanban}
        label={t('boardTab.showBoard')}
        active={activeView === 'board'}
        onPress={() => onSelectView('board')}
      />
      <View style={styles.spacer} />
      {status}
      <RailButton testID="rail-settings" icon={Gear} label={t('settings:header.title')} onPress={onSettings} />
    </View>
  )
}

function RailDivider() {
  const theme = useTheme()
  return <View style={[styles.divider, { backgroundColor: theme.border }]} />
}

function RailButton({
  icon: IconComponent,
  label,
  onPress,
  testID,
  active = false,
  badge = 0,
  badgeLabel,
}: {
  icon: Icon
  label: string
  onPress: () => void
  testID: string
  active?: boolean
  badge?: number
  badgeLabel?: string
}) {
  const theme = useTheme()
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const fullLabel = badgeLabel ? `${label}, ${badgeLabel}` : label
  return (
    // The hovered button rises above the ones after it, or they would cover its tooltip.
    <View style={{ zIndex: hovered || focused ? 1 : 0 }}>
      <Pressable
        testID={testID}
        onPress={onPress}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        accessibilityRole="button"
        accessibilityLabel={fullLabel}
        accessibilityState={{ selected: active }}
        style={({ pressed }) => [
          styles.button,
          hovered || active ? { backgroundColor: `${theme.text.accent}1f` } : null,
          { opacity: pressed ? 0.5 : 1 },
        ]}
      >
        <IconComponent size={20} color={active ? theme.text.accent : theme.text.secondary} />
        {badge > 0 ? (
          <View style={[styles.badge, { backgroundColor: theme.status.waiting }]}>
            <Text style={[styles.badgeText, { color: theme.bg.primary }]}>{badge}</Text>
          </View>
        ) : null}
      </Pressable>
      {hovered || focused ? (
        <View
          testID={`${testID}-tooltip`}
          aria-hidden
          style={[styles.tooltip, { backgroundColor: theme.bg.card, borderColor: theme.border }]}
        >
          <Text style={{ color: theme.text.primary, fontSize: font.sm }} numberOfLines={1}>
            {fullLabel}
          </Text>
        </View>
      ) : null}
    </View>
  )
}

const styles = StyleSheet.create({
  rail: { flex: 1, alignItems: 'center', paddingVertical: spacing.md, gap: spacing.sm },
  divider: { width: 24, height: StyleSheet.hairlineWidth, marginVertical: spacing.xs },
  spacer: { flex: 1 },
  button: { width: 36, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  badge: {
    position: 'absolute',
    top: 0,
    end: 0,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { fontSize: 10, fontWeight: '700' },
  tooltip: {
    position: 'absolute',
    start: 44,
    top: 4,
    height: 28,
    paddingHorizontal: spacing.sm,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
    justifyContent: 'center',
    pointerEvents: 'none',
    width: 'max-content',
  },
})
