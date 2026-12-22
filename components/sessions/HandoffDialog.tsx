import React from 'react'
import { StyleSheet, Text } from 'react-native'
import { useTranslation } from 'react-i18next'
import { CriticalDialog } from '@/components/alerts/CriticalDialog'
import { useModalTransition } from '@/hooks/useModalTransition'
import { font, type Theme } from '@/constants/theme'
import { useTheme } from '@/contexts/ThemeContext'
import { blockTextDirectionStyle, useAppDirection } from '@/lib/rtl'

interface Props {
  visible: boolean
  /** Display name of the server the session runs on. */
  server: string
  /** A turn is in flight, so stopping cuts it. */
  running: boolean
  /** App the server can open on the tmux session; adds a second confirm button. */
  terminalName?: string
  /** No tmux on the host: the terminal always opens, so only the open button makes sense. */
  terminalOnly?: boolean
  /** The hand-off request is in flight: spinner, no buttons, can't be dismissed. */
  busy?: boolean
  onConfirm: () => void
  onConfirmOpen: () => void
  onDismiss: () => void
  /** The dialog has left the screen, so another native surface may present. */
  onClosed?: () => void
}

export function HandoffDialog({ visible, server, running, terminalName, terminalOnly, busy = false, onConfirm, onConfirmOpen, onDismiss, onClosed }: Props) {
  const { t } = useTranslation(['sessions', 'common'])
  const transition = useModalTransition(visible, () => onClosed?.())
  const theme = useTheme()
  const styles = makeStyles(theme)
  const { direction } = useAppDirection()
  const singleTerminal = terminalOnly === true && terminalName !== undefined
  const confirmActions = singleTerminal
    ? [{ label: t('handoff.confirmTerminal', { terminal: terminalName }), onPress: onConfirmOpen, testID: 'session-handoff-confirm-open' }]
    : [
        { label: t('handoff.confirm'), onPress: onConfirm, testID: 'session-handoff-confirm' },
        ...(terminalName
          ? [{ label: t('handoff.confirmOpen', { terminal: terminalName }), onPress: onConfirmOpen, testID: 'session-handoff-confirm-open' }]
          : []),
      ]

  return (
    <CriticalDialog
      {...transition}
      level="warning"
      title={t('handoff.title')}
      message={t('handoff.body', { server })}
      onRequestClose={onDismiss}
      busy={busy}
      dismissable={!busy}
      testID="session-handoff-dialog"
      actions={[
        { label: t('common:button.cancel'), variant: 'secondary', onPress: onDismiss, testID: 'session-handoff-cancel' },
        ...confirmActions,
      ]}
      stacked={terminalName !== undefined && !singleTerminal}
    >
      {running ? (
        <Text style={[styles.interrupt, blockTextDirectionStyle(direction)]} testID="session-handoff-interrupt">
          {t('handoff.interruptWarning')}
        </Text>
      ) : null}
    </CriticalDialog>
  )
}

function makeStyles(theme: Theme) {
  return StyleSheet.create({
    interrupt: { color: theme.text.secondary, fontSize: font.sm },
  })
}
