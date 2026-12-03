/* eslint-disable i18next/no-literal-string -- QA/DEV diagnostics only; this file holds no user-facing copy */
import { useCallback, useEffect, useRef } from 'react'
import { Alert } from 'react-native'
import { IS_QA_APP } from '@/lib/appScheme'
import { clientLog } from '@/lib/clientLog'

// Native modal events arrive on the JS thread, so a starved thread delays them;
// the margin keeps that from reading as a dropped modal.
const TIMEOUT_MS = 2500

const ENABLED = __DEV__ || IS_QA_APP

let alertOpen = false

function report(name: string, problem: string) {
  const line = `[modal-watchdog] ${name}: ${problem}`
  console.warn(line)
  clientLog.warn('modal-watchdog', line, { name, problem })
  if (alertOpen) return
  alertOpen = true
  // A banner in the React tree would sit under the very modal that is stuck;
  // a native alert is presented above it.
  Alert.alert('Modal glitch (QA/DEV only)', `${line}\n\nIf taps are now blocked, this is the stuck-modal bug.`, [
    { text: 'OK', onPress: () => { alertOpen = false } },
  ], { onDismiss: () => { alertOpen = false } })
}

/**
 * QA/DEV only. iOS presents one modal per window and drops one silently when two
 * overlap, leaving an invisible modal that swallows every tap. A RN Modal
 * reports `onShow` once it is really up and, on iOS, `onDismiss` once it is
 * really gone, so a modal JS asked to open that never reported showing, or one
 * asked to close that never reported leaving, is that bug happening.
 *
 * `watchDismiss: false` for a Modal that unmounts instead of hiding: it has no
 * `onDismiss` to deliver, so silence would read as a false alarm.
 */
export function useModalWatchdog(name: string, visible: boolean, { watchDismiss = true } = {}) {
  const presented = useRef(false)
  const wasVisible = useRef(false)

  useEffect(() => {
    if (!ENABLED) return
    const was = wasVisible.current
    wasVisible.current = visible
    if (visible === was) return
    if (visible) {
      const id = setTimeout(() => {
        if (!presented.current) report(name, 'asked to open but never reported showing (presentation dropped)')
      }, TIMEOUT_MS)
      return () => clearTimeout(id)
    }
    if (!watchDismiss) return
    const id = setTimeout(() => {
      if (presented.current) report(name, 'asked to close but never reported dismissing (left over the app)')
    }, TIMEOUT_MS)
    return () => clearTimeout(id)
  }, [name, visible, watchDismiss])

  const onShow = useCallback(() => { presented.current = true }, [])
  const onDismiss = useCallback(() => { presented.current = false }, [])
  return { onShow, onDismiss }
}
