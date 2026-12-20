import { act } from '@testing-library/react-native'
import { dialogManager, ROOT_SCOPE } from '@/services/dialog-manager'
import { useDialogStore } from '@/stores/dialogs'
import type { DialogRequest } from '@/types/dialogs'

/** For suites that render without AlertHost, which normally mounts the root scope. */
export function mountRootDialogScope() {
  beforeEach(() => dialogManager.mount(ROOT_SCOPE))
  afterEach(() => act(() => { dialogManager.invalidate(ROOT_SCOPE) }))
}

export function openDialogs(): readonly DialogRequest[] {
  return useDialogStore.getState().queue
}

export function currentDialog(scope: string = ROOT_SCOPE): DialogRequest | undefined {
  return openDialogs().find(request => request.scope === scope)
}

/** Answer the scope's front request as if its action (or Back, for null) were pressed. */
export async function answerDialog(actionId: string | null, scope: string = ROOT_SCOPE) {
  const request = currentDialog(scope)
  if (!request) throw new Error(`No dialog is open in scope ${scope}`)
  await act(async () => { dialogManager.answer(request.id, actionId) })
}
