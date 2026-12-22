import { createContext, useContext, useLayoutEffect, useMemo } from 'react'
import { dialogManager, ROOT_SCOPE } from '@/services/dialog-manager'
import { useDialogStore } from '@/stores/dialogs'

export const DialogScopeContext = createContext(ROOT_SCOPE)

/** Pass a stable identity for the target when a component can be reused in place. */
export function useDialog(identity?: string, scope?: string) {
  const parent = useContext(DialogScopeContext)
  const generation = useDialogStore(s => s.generation)
  const client = useMemo(
    () => dialogManager.client(scope ?? parent, generation),
    // Changing the target retires its owner, even if the modal stays visible.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope, parent, generation, identity],
  )
  useLayoutEffect(() => client.connect(), [client])
  return client.dialog
}

/**
 * A root client for a report that must outlive its component, e.g. a list row
 * that unmounts before its request answers. It is not cancelled on unmount, but
 * still dies with the sign-in generation that was current when it was rendered.
 */
export function useDetachedDialog() {
  const generation = useDialogStore(s => s.generation)
  return useMemo(() => dialogManager.client(ROOT_SCOPE, generation).dialog, [generation])
}
