import React, { useMemo, useState } from 'react'
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native'
import type { FlowDefinition } from '@threadbase-sh/agent-types'
import type { TFunction } from 'i18next'
import { CaretRight, CheckCircle, X } from 'phosphor-react-native'
import { useTranslation } from 'react-i18next'
import { SafeAreaView } from 'react-native-safe-area-context'
import { InlineError } from '@/components/alerts/InlineError'
import { sessionRowTitle, storedNameFor } from '@/components/sessions/shared/rowTitle'
import { PaneModal } from '@/components/ui/PaneModal'
import { SkeletonBox } from '@/components/ui/Skeleton'
import { MIN_TOUCH_TARGET } from '@/constants/a11y'
import { font, radius, spacing, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { useFlows, useUnfinishedSessions } from '@/hooks/useFlows'
import { firstStrongDirection, textDirectionStyle, useAppDirection, useDirectionStyle } from '@/lib/rtl'
import { generateUUID } from '@/services/device-id'
import { useSessionNamesStore } from '@/stores/sessionNames'
import type { Session } from '@/types/api'

// The one flow every worker has, so it can start without the list.
const DEFAULT_FLOW = 'default'

interface SheetProps {
  title: string
  testID: string
  onClose: () => void
  children: React.ReactNode
}

function Sheet({ title, testID, onClose, children }: SheetProps) {
  const theme = useTheme()
  const styles = useMemo(() => makeStyles(theme), [theme])
  const directionStyle = useDirectionStyle()
  const { direction } = useAppDirection()
  const { t } = useTranslation('common')
  return (
    <PaneModal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <SafeAreaView style={[styles.root, directionStyle]} edges={['bottom']} testID={testID}>
        <View style={styles.header}>
          <Text style={[styles.title, textDirectionStyle(direction)]}>{title}</Text>
          <TouchableOpacity
            onPress={onClose}
            accessibilityRole="button"
            accessibilityLabel={t('button.cancel')}
            hitSlop={8}
            style={styles.closeBtn}
            testID="flow-sheet-close"
          >
            <X size={22} color={theme.text.secondary} />
          </TouchableOpacity>
        </View>
        {children}
      </SafeAreaView>
    </PaneModal>
  )
}

interface FlowPickerProps {
  serverId: string
  /** The flow to preselect, when the worker still has it. */
  initialFlow?: string
  onClose: () => void
  onStart: (flow: string, idempotencyKey: string) => void
}

export function FlowPicker({ serverId, initialFlow, onClose, onStart }: FlowPickerProps) {
  const theme = useTheme()
  const styles = useMemo(() => makeStyles(theme), [theme])
  const { direction } = useAppDirection()
  const { t } = useTranslation('common')
  const { data, isPending } = useFlows(serverId)
  const [picked, setPicked] = useState<string>()
  // One key per opening: a second tap, or a retry of the start, must reach the
  // server as the same request and not start a second session.
  const [idempotencyKey] = useState(generateUUID)

  const listed = data && data.length > 0
  const flows: FlowDefinition[] = listed ? data : [{ name: DEFAULT_FLOW, steps: [] }]
  const selected =
    [picked, initialFlow, DEFAULT_FLOW].find((name) => flows.some((flow) => flow.name === name)) ?? flows[0].name
  const copyStyle = textDirectionStyle(direction)
  const ownDirection = (text: string) => textDirectionStyle(firstStrongDirection(text) ?? direction)

  return (
    <Sheet title={t('flow.title')} testID="flow-picker" onClose={onClose}>
      <ScrollView>
        {isPending ? (
          <View style={styles.loading} testID="flow-loading">
            <SkeletonBox height={48} borderRadius={radius.md} />
          </View>
        ) : (
          <>
            {listed ? null : (
              <Text style={[styles.note, copyStyle]} testID="flow-only-default">{t('flow.onlyDefault')}</Text>
            )}
            {flows.map((flow) => {
              const isSelected = flow.name === selected
              return (
                <TouchableOpacity
                  key={flow.name}
                  style={styles.row}
                  onPress={() => setPicked(flow.name)}
                  accessibilityRole="radio"
                  accessibilityState={{ selected: isSelected }}
                  testID={`flow-option-${flow.name}`}
                >
                  {isSelected ? (
                    <CheckCircle size={20} color={theme.text.accent} weight="fill" />
                  ) : (
                    <View style={styles.unselected} />
                  )}
                  <View style={styles.textWrap}>
                    <Text style={[styles.name, ownDirection(flow.name)]}>{flow.name}</Text>
                    {flow.description ? (
                      <Text style={[styles.detail, ownDirection(flow.description)]}>{flow.description}</Text>
                    ) : null}
                    {flow.steps?.length ? (
                      <Text style={[styles.detail, copyStyle]}>{t('flow.steps', { count: flow.steps.length })}</Text>
                    ) : null}
                  </View>
                </TouchableOpacity>
              )
            })}
          </>
        )}
      </ScrollView>
      <TouchableOpacity
        style={[styles.startBtn, isPending && styles.startBtnDisabled]}
        onPress={() => onStart(selected, idempotencyKey)}
        disabled={isPending}
        accessibilityRole="button"
        testID="flow-start"
      >
        <Text style={styles.startBtnText}>{t('flow.start')}</Text>
      </TouchableOpacity>
    </Sheet>
  )
}

function runStateLabel(session: Session, t: TFunction<'common'>): string | null {
  switch (session.ending) {
    case 'stopped':
      return t('flow.state.stopped')
    case 'failed':
      return t('flow.state.failed')
  }
  switch (session.status) {
    case 'running':
      return t('flow.state.running')
    case 'waiting_input':
      return t('flow.state.waiting')
    default:
      return null
  }
}

interface UnfinishedSessionsProps {
  serverId: string
  folder: { path: string; name: string }
  onClose: () => void
  onOpen: (sessionId: string) => void
}

export function UnfinishedSessions({ serverId, folder, onClose, onOpen }: UnfinishedSessionsProps) {
  const theme = useTheme()
  const styles = useMemo(() => makeStyles(theme), [theme])
  const { direction } = useAppDirection()
  const { t } = useTranslation('common')
  const { data, isPending, refetch } = useUnfinishedSessions(serverId, folder.path)
  const names = useSessionNamesStore((s) => s.names)
  const nameOrigins = useSessionNamesStore((s) => s.nameOrigin)
  const copyStyle = textDirectionStyle(direction)

  const renderBody = () => {
    if (isPending) {
      return (
        <View style={styles.loading} testID="unfinished-loading">
          <SkeletonBox height={48} borderRadius={radius.md} />
        </View>
      )
    }
    if (!Array.isArray(data)) {
      return (
        <View style={styles.loading}>
          <InlineError
            title={t('flow.unfinishedFailedTitle')}
            message={t('flow.unfinishedFailed')}
            onRetry={() => void refetch()}
            testID="unfinished-error"
          />
        </View>
      )
    }
    if (data.length === 0) {
      return <Text style={[styles.note, copyStyle]} testID="unfinished-empty">{t('flow.unfinishedNone')}</Text>
    }
    return data.map((session) => {
      const title = sessionRowTitle(session, storedNameFor(names, nameOrigins, serverId, session.id))
      const state = runStateLabel(session, t)
      return (
        <TouchableOpacity
          key={session.id}
          style={styles.row}
          onPress={() => onOpen(session.id)}
          accessibilityRole="button"
          testID={`unfinished-session-${session.id}`}
        >
          <View style={styles.textWrap}>
            <Text style={[styles.name, textDirectionStyle(firstStrongDirection(title) ?? direction)]} numberOfLines={2}>
              {title}
            </Text>
            <View style={styles.meta}>
              {session.flow ? <Text style={styles.detail}>{session.flow.name}</Text> : null}
              {state ? <Text style={[styles.detail, copyStyle]}>{state}</Text> : null}
            </View>
          </View>
          <CaretRight size={16} color={theme.text.secondary} />
        </TouchableOpacity>
      )
    })
  }

  return (
    <Sheet title={t('flow.unfinishedTitle', { name: folder.name })} testID="unfinished-sessions" onClose={onClose}>
      <ScrollView>{renderBody()}</ScrollView>
    </Sheet>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.bg.primary },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
    },
    title: { flex: 1, color: theme.text.primary, fontSize: font.lg, fontWeight: '600' },
    closeBtn: {
      minWidth: MIN_TOUCH_TARGET,
      minHeight: MIN_TOUCH_TARGET,
      alignItems: 'center',
      justifyContent: 'center',
    },
    loading: { padding: spacing.lg },
    note: {
      color: theme.text.secondary,
      fontSize: font.sm,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      minHeight: MIN_TOUCH_TARGET,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
      gap: spacing.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.border,
    },
    unselected: { width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: theme.text.secondary },
    textWrap: { flex: 1, gap: 2 },
    meta: { flexDirection: 'row', gap: spacing.md },
    name: { color: theme.text.primary, fontSize: font.base },
    detail: { color: theme.text.secondary, fontSize: font.sm },
    startBtn: {
      margin: spacing.lg,
      backgroundColor: theme.text.accent,
      borderRadius: radius.md,
      paddingVertical: spacing.md,
      alignItems: 'center',
    },
    startBtnDisabled: { opacity: 0.6 },
    startBtnText: { color: theme.text.onAccent, fontSize: font.base, fontWeight: '600' },
  })
}
