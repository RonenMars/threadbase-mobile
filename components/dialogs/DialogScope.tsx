import { useLayoutEffect } from 'react'
import { Keyboard, Modal, Platform, StyleSheet, View, type ModalProps } from 'react-native'
import { PaneModal } from '@/components/ui/PaneModal'
import { DialogScopeContext } from '@/hooks/useDialog'
import { useModalTransition } from '@/hooks/useModalTransition'
import { dialogManager } from '@/services/dialog-manager'
import { useDialogStore } from '@/stores/dialogs'
import { Dialog } from './Dialog'
import { promptProps } from './DialogHost'

type Props = ModalProps & { scope: string; pane?: boolean; visible: boolean; suspended?: boolean }

/** The existing sheet owns Back. Native prompts are siblings of its content,
 * never another native Modal. Web uses RNW's portal, focus trap and Escape stack. */
export function DialogScope({ scope, pane, visible, suspended, onRequestClose, onDismiss, children, ...props }: Props) {
  const Container = pane ? PaneModal : Modal
  const rootPresented = useDialogStore(s => s.rootPresented)
  const transition = useModalTransition(visible && !rootPresented, () => {
    dialogManager.dismissed(scope)
    onDismiss?.()
  })
  const request = useDialogStore(s =>
    s.scopes.at(-1) === scope ? s.queue.find(r => r.scope === scope) : undefined,
  )

  useLayoutEffect(() => {
    if (!transition.visible || suspended) return
    dialogManager.mount(scope)
    return () => dialogManager.invalidate(scope)
  }, [scope, transition.visible, suspended])
  useLayoutEffect(() => () => dialogManager.dismissed(scope), [scope])

  useLayoutEffect(() => {
    if (request && Platform.OS !== 'web') Keyboard.dismiss()
  }, [request])

  const prompt = request && promptProps(request, value => dialogManager.answer(request.id, value))
  return (
    <Container
      {...props}
      visible={transition.visible && !suspended}
      onDismiss={transition.onDismiss}
      onRequestClose={prompt?.onRequestClose ?? onRequestClose}
    >
      <DialogScopeContext.Provider value={scope}>
        <View
          style={styles.body}
          pointerEvents={prompt ? 'none' : 'auto'}
          accessibilityElementsHidden={!!prompt}
          importantForAccessibility={prompt ? 'no-hide-descendants' : 'auto'}
          aria-hidden={!!prompt}
        >
          {children}
        </View>
        {prompt ? (
          <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
            <Dialog {...prompt} visible inline={Platform.OS !== 'web'} />
          </View>
        ) : null}
      </DialogScopeContext.Provider>
    </Container>
  )
}

const styles = StyleSheet.create({ body: { flex: 1 } })
