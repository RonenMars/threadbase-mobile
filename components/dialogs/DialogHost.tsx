import { useLayoutEffect, useState } from 'react'
import { dialogManager, ROOT_SCOPE } from '@/services/dialog-manager'
import { useDialogStore } from '@/stores/dialogs'
import { useModalTransition } from '@/hooks/useModalTransition'
import type { DialogRequest } from '@/types/dialogs'
import { Dialog, type DialogProps } from './Dialog'

type Answer = { id: number; value: string | null }

export function promptProps(request: DialogRequest, answer: (value: string | null) => void) {
  return {
    title: request.title,
    message: request.message,
    onRequestClose: () => answer(null),
    stacked: request.actions.length > 2,
    actions: request.actions.map(({ id, label, variant }) => ({
      label,
      variant,
      testID: `dialog-action-${id}`,
      onPress: () => answer(id),
    })),
  }
}

// One native presentation for both root surfaces. Critical alerts retain their
// own arbitration and temporarily take precedence over the interactive queue.
export function DialogHost({ critical }: { critical?: Omit<DialogProps, 'visible'> }) {
  const covered = useDialogStore(s => s.scopes.length > 0)
  const request = useDialogStore(s => s.queue.find(r => r.scope === ROOT_SCOPE))
  const [selection, setSelection] = useState<Answer | null>(null)

  useLayoutEffect(() => {
    dialogManager.mount(ROOT_SCOPE)
    return () => {
      dialogManager.invalidate(ROOT_SCOPE)
      useDialogStore.setState({ rootPresented: false })
    }
  }, [])

  const transition = useModalTransition(!covered && !selection && !!(critical || request), dismissed => {
    // A continuation may launch another native surface (notably the camera).
    useDialogStore.setState({ rootPresented: false })
    setSelection(null)
    if (selection) dialogManager.answer(selection.id, dismissed ? selection.value : null)
  })

  useLayoutEffect(() => {
    if (transition.visible) useDialogStore.setState({ rootPresented: true })
  }, [transition.visible])

  const props = critical ?? (request && promptProps(request, value => {
    setSelection(first => first ?? { id: request.id, value })
  }))

  return <Dialog {...(props ?? { title: '', onRequestClose: () => {} })} {...transition} />
}
