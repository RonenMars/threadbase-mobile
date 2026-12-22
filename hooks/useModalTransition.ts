import { useEffect, useEffectEvent, useState } from 'react'
import { Platform } from 'react-native'

/** Keep the same Modal mounted and defer a reopen until the previous dismissal. */
export function useModalTransition(visible: boolean, afterDismiss: (dismissed: boolean) => void) {
  const [phase, setPhase] = useState(visible ? 'open' : 'closed')
  if (phase === 'closed' && visible) setPhase('open')
  if (phase === 'open' && !visible) setPhase('closing')

  function finish(dismissed: boolean) {
    if (phase !== 'closing') return
    setPhase('closed')
    afterDismiss(dismissed)
  }

  const release = useEffectEvent(finish)
  useEffect(() => {
    if (phase !== 'closing') return
    // Android removes its host on the hidden commit and has no onDismiss.
    if (Platform.OS === 'android') {
      const frame = requestAnimationFrame(() => release(true))
      return () => cancelAnimationFrame(frame)
    }
    // As in ThinkingBubble, don't strand the queue if a native callback is
    // lost. A timeout can release the host, never authorize an action.
    const timer = setTimeout(() => release(false), 1000)
    return () => clearTimeout(timer)
  }, [phase])

  return { visible: phase === 'open', onDismiss: () => finish(true) }
}
