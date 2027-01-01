import { useRef, type ComponentRef, type ReactNode } from 'react'
import { View, Text, TouchableOpacity, Pressable, StyleSheet } from 'react-native'
import { DotsThreeVertical } from 'phosphor-react-native'
import { useTranslation } from 'react-i18next'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { showsProviderMark } from '@/lib/providerDominance'
import { ProviderMark } from '@/components/sessions/shared/ProviderMark'
import { SessionDraftMark } from '@/components/sessions/shared/SessionDraftMark'
import { useHasDraft } from '@/stores/drafts'
import type { ProviderName } from '@/constants/providers'
import { ServerChip } from '@/components/sessions/shared/ServerChip'
import type { MenuAnchor } from '@/components/sessions/SessionActionSheet'
import { SERVER_COLOR_DEFAULT } from '@/components/sessions/shared/serverPalette'

interface Props {
  title: string
  /** Rail and border colour; the card itself is always opaque `bg.secondary`. */
  color: string
  /** Solid border for Needs-you, faint accent border for Working. */
  emphasis: 'solid' | 'faint'
  serverLabel?: string | null
  serverColor?: string | null
  provider?: ProviderName
  dominantProvider?: ProviderName
  onPress: () => void
  onLongPress?: () => void
  /** Shows the ⋮ button that opens the session's action menu, given the button's window box. */
  onMenuPress?: (anchor: MenuAnchor) => void
  accessibilityLabel: string
  /** The session whose unsent draft the card marks; omit for a card with no composer behind it. */
  draft?: { serverId: string; sessionId: string }
  testID?: string
  isFirst?: boolean
  /** Open in the web split's right pane. */
  selected?: boolean
  /** Non-interactive content under the title. The card button wraps it, so nothing pressable belongs here. */
  children: ReactNode
  /** A pressable line (the question bar). A sibling of the card button, not a child: a button inside a button is invalid DOM on web. */
  action?: ReactNode
  /** Non-interactive content under `action`; a second tap zone that opens the session like the title does. */
  footer?: ReactNode
  /** Anything pressable or portalled that must not sit inside a card button (end-session status, menus, modals). */
  after?: ReactNode
}

const MENU_ICON_SIZE = 18

/** Opaque card with a 3 px state rail: the shell shared by Needs-you and Working. */
export function LiveCard({
  title,
  color,
  emphasis,
  serverLabel,
  serverColor,
  provider,
  dominantProvider,
  onPress,
  onLongPress,
  onMenuPress,
  accessibilityLabel,
  draft,
  testID,
  isFirst,
  selected,
  children,
  action,
  footer,
  after,
}: Props) {
  const theme = useTheme()
  const { t } = useTranslation('sessions')
  const styles = makeStyles(theme)
  const hasDraft = useHasDraft(draft?.serverId ?? '', draft?.sessionId ?? '')
  const menuRef = useRef<ComponentRef<typeof Pressable>>(null)
  const borderColor = selected ? theme.text.accent : emphasis === 'solid' ? `${color}80` : `${theme.text.accent}2e`
  const cardTestID = isFirst ? 'first-session-card' : selected ? 'now-row-selected' : undefined

  return (
    <View style={[styles.card, { borderColor }, selected && styles.selected]} testID={cardTestID}>
      <View style={styles.row}>
        <View style={[styles.rail, { backgroundColor: color }]} />
        <View style={styles.body}>
          <TouchableOpacity
            testID={testID}
            onPress={onPress}
            onLongPress={onLongPress}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel={hasDraft ? `${accessibilityLabel}, ${t('row.hasDraft')}` : accessibilityLabel}
            style={styles.zone}
          >
            <View style={[styles.titleRow, onMenuPress ? styles.titleRowWithMenu : null]}>
              <Text style={styles.title} numberOfLines={2}>{title}</Text>
              {draft ? <SessionDraftMark serverId={draft.serverId} sessionId={draft.sessionId} decorative /> : null}
              {showsProviderMark(provider, dominantProvider) && provider ? (
                <ProviderMark provider={provider} />
              ) : null}
              {serverLabel ? (
                <ServerChip label={serverLabel} color={serverColor ?? SERVER_COLOR_DEFAULT} variant="label" />
              ) : null}
            </View>
            {children}
          </TouchableOpacity>
          {action}
          {footer ? (
            // Same press as the title but out of the screen-reader tree: the title button already names it.
            <TouchableOpacity onPress={onPress} onLongPress={onLongPress} activeOpacity={0.75} accessible={false}>
              {footer}
            </TouchableOpacity>
          ) : null}
          {after}
        </View>
      </View>
      {onMenuPress ? (
        // Sibling of the card button, not a child: a button inside a button is invalid DOM on web.
        <Pressable
          ref={menuRef}
          onPress={() => menuRef.current?.measureInWindow((x, y, width, height) => onMenuPress({ x, y, width, height }))}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel={t('endSession.menu')}
          testID={testID ? `${testID}-menu` : undefined}
          style={({ pressed }) => [styles.menu, { opacity: pressed ? 0.5 : 1 }]}
        >
          <DotsThreeVertical size={MENU_ICON_SIZE} color={theme.text.secondary} weight="bold" />
        </Pressable>
      ) : null}
    </View>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    card: {
      backgroundColor: theme.bg.secondary,
      borderWidth: 1,
      borderRadius: radius.lg - 4,
      overflow: 'hidden',
      marginBottom: spacing.sm - 1,
    },
    selected: { borderWidth: 2 },
    row: { flexDirection: 'row', alignItems: 'stretch' },
    rail: { width: 3 },
    body: {
      flex: 1,
      padding: spacing.md,
      gap: spacing.sm - 1,
    },
    zone: { gap: spacing.sm - 1 },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: spacing.sm,
    },
    titleRowWithMenu: { paddingEnd: MENU_ICON_SIZE + spacing.sm },
    menu: { position: 'absolute', top: spacing.md, end: spacing.md },
    title: {
      flex: 1,
      color: theme.text.primary,
      fontSize: font.base,
      fontWeight: '600',
      lineHeight: font.base + 4,
    },
  })
}
