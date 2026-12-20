import { useLayoutEffect } from 'react'
import { sameDialogServer } from '@/lib/dialogServer'
import { dialogManager } from '@/services/dialog-manager'
import { useServersStore } from '@/stores/servers'
import { StatusSheet } from '@/components/alerts/StatusSheet'
import { RecoveryHost } from '@/components/alerts/RecoveryHost'
import { DialogHost } from '@/components/dialogs/DialogHost'
import type { DialogActionProps } from '@/components/dialogs/DialogAction'
import { SlowQueryBanner } from '@/components/SlowQueryBanner'
import { useAlertAnnouncements } from '@/hooks/useAlertAnnouncements'
import { useRequestFailureAlerts } from '@/hooks/useRequestFailureAlerts'
import { useArbitratedAlerts } from '@/hooks/useArbitratedAlerts'
import { useAlertStore } from '@/stores/alerts'
import { useTranslation } from 'react-i18next'

function CriticalDialogHost() {
  const { t } = useTranslation('common')
  const critical = useArbitratedAlerts().critical
  const dismiss = useAlertStore((s) => s.dismiss)
  if (!critical) return <DialogHost />

  const close = () => {
    critical.onClose?.()
    dismiss(critical.id)
  }
  const actions: DialogActionProps[] = [{
    label: t('button.close'),
    onPress: close,
    variant: 'secondary',
    testID: 'critical-dialog-close',
  }]
  if (critical.buttonText && critical.buttonAction) {
    const run = critical.buttonAction
    actions.push({
      label: critical.buttonText,
      onPress: () => {
        run()
        dismiss(critical.id)
      },
      variant: critical.buttonVariant ?? 'primary',
      testID: 'critical-dialog-action',
    })
  }

  return (
    <DialogHost critical={{
      level: critical.level,
      testID: 'critical-dialog',
      title: critical.title,
      message: critical.message,
      onRequestClose: close,
      actions,
    }} />
  )
}

export function AlertHost() {
  // Removing the last pairing is logout. Also invalidate approvals if a
  // server is removed or re-paired under the same id while a prompt is open.
  useLayoutEffect(() => useServersStore.subscribe((next, previous) => {
    if (previous.activeServerIds.some(id => !next.activeServerIds.includes(id) ||
      (previous.servers[id] && !sameDialogServer(previous.servers[id], next.servers[id])))) {
      dialogManager.cancelAll()
    }
  }), [])
  useAlertAnnouncements()
  useRequestFailureAlerts()
  return (
    <>
      <SlowQueryBanner />
      <RecoveryHost />
      <CriticalDialogHost />
      <StatusSheet />
    </>
  )
}
