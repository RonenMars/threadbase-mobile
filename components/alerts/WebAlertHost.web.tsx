import React from 'react'
import { Alert, Linking, type AlertButton, type AlertOptions } from 'react-native'
import { useTranslation } from 'react-i18next'
import i18n from '@/lib/i18n'
import { create } from 'zustand'
import { CriticalDialog } from '@/components/alerts/CriticalDialog'

type AlertRequest = { title: string; message?: string; buttons?: AlertButton[]; options?: AlertOptions }

const VARIANTS = { default: 'primary', cancel: 'secondary', destructive: 'destructive' } as const

const useAlertQueue = create<{ queue: AlertRequest[] }>(() => ({ queue: [] }))

// react-native-web's Alert.alert is an empty function, so every alert, and every
// action behind a confirmation button, silently did nothing on web.
// Replaced at import so an alert raised before the host mounts is still queued.
Alert.alert = (title, message, buttons, options) =>
  useAlertQueue.setState((s) => ({
    queue: [...s.queue, { title: title ?? '', message: message ?? undefined, buttons, options }],
  }))

// react-native-web has no Linking.openSettings, so every "Open Settings" button threw.
// A page cannot open the browser's permission settings; say where they are instead.
Linking.openSettings = async () => Alert.alert(i18n.t('common:error.browserSiteSettings'))

export function WebAlertHost() {
  const { t } = useTranslation('common')
  const request = useAlertQueue((s) => s.queue[0])
  if (!request) return null

  const buttons: AlertButton[] = request.buttons?.length ? request.buttons : [{}]
  const cancel = buttons.find((b) => b.style === 'cancel')

  const press = (button?: AlertButton) => {
    // Dequeue first, so an alert raised by onPress lines up behind what is left.
    useAlertQueue.setState((s) => ({ queue: s.queue.slice(1) }))
    button?.onPress?.()
  }

  return (
    <CriticalDialog
      visible
      title={request.title}
      message={request.message}
      level={buttons.some((b) => b.style === 'destructive') ? 'warning' : 'info'}
      stacked={buttons.length > 2}
      dismissable={request.options?.cancelable !== false && (!!cancel || !request.buttons?.length)}
      onRequestClose={() => press(cancel)}
      testID="web-alert"
      actions={buttons.map((button, i) => ({
        label: button.text ?? t('button.ok'),
        variant: VARIANTS[button.style ?? 'default'],
        onPress: () => press(button),
        testID: `web-alert-button-${i}`,
      }))}
    />
  )
}
