import { useLayoutEffect, useState, type ReactNode } from 'react'
import { Platform } from 'react-native'
import { DialogScopeContext } from '@/hooks/useDialog'
import { useModalTransition } from '@/hooks/useModalTransition'
import { dialogManager } from '@/services/dialog-manager'
import { useDialogStore } from '@/stores/dialogs'
import { Dialog } from './Dialog'
import { promptProps } from './DialogHost'

type Answer = { id: number; value: string | null }

const NATIVE_SHEET = Platform.OS === 'ios'

/** The scope to pass to useDialog from the screen that renders ScreenDialogScope. */
export function screenDialogScope(scope: string) {
  return NATIVE_SHEET ? scope : undefined
}

/**
 * For a route iOS presents as a native modal sheet. The root host presents from
 * the root view controller, which UIKit refuses while the sheet is up, so this
 * screen's prompts present from inside the sheet and root prompts wait for it
 * to close. Other platforms stack a root dialog above the route normally.
 */
export function ScreenDialogScope({ scope, children }: { scope: string; children: ReactNode }) {
  if (!NATIVE_SHEET) return children
  return <SheetDialogScope scope={scope}>{children}</SheetDialogScope>
}

function SheetDialogScope({ scope, children }: { scope: string; children: ReactNode }) {
  const request = useDialogStore(s =>
    s.scopes.at(-1) === scope ? s.queue.find(r => r.scope === scope) : undefined,
  )
  const [selection, setSelection] = useState<Answer | null>(null)

  useLayoutEffect(() => {
    dialogManager.mount(scope)
    return () => {
      dialogManager.invalidate(scope)
      dialogManager.dismissed(scope)
    }
  }, [scope])

  const transition = useModalTransition(!selection && !!request, dismissed => {
    setSelection(null)
    if (selection) dialogManager.answer(selection.id, dismissed ? selection.value : null)
  })

  const props = request && promptProps(request, value => {
    setSelection(first => first ?? { id: request.id, value })
  })

  return (
    <DialogScopeContext.Provider value={scope}>
      {children}
      <Dialog {...(props ?? { title: '', onRequestClose: () => {} })} {...transition} />
    </DialogScopeContext.Provider>
  )
}
