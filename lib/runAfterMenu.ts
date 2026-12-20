import type { RefObject } from 'react'
import { Platform } from 'react-native'

/**
 * Close a native menu, then run the chosen item once the menu has dismissed.
 * iOS refuses to present the item's own dialog while the menu is still leaving.
 * Web has no such race and must keep the click's user activation, so it runs now.
 */
export function runAfterMenu(
  pending: RefObject<(() => void) | null>,
  action: () => void,
  close: () => void,
) {
  if (Platform.OS === 'web') {
    close()
    action()
    return
  }
  if (pending.current) return
  pending.current = action
  close()
}
