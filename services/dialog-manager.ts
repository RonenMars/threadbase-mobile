import i18n from '@/lib/i18n'
import { useDialogStore } from '@/stores/dialogs'
import type { ChooseOptions, DialogClient, DialogRequest } from '@/types/dialogs'

export const ROOT_SCOPE = 'root'

type Pending = {
  owner: symbol
  resolve: (value: string | null) => void
}

class DialogManager {
  private nextId = 0
  private pending = new Map<number, Pending>()
  private mounted = new Set<string>()

  mount(scope: string) {
    this.mounted.add(scope)
    if (scope !== ROOT_SCOPE) {
      useDialogStore.setState(({ scopes }) => ({ scopes: [...scopes.filter(s => s !== scope), scope] }))
    }
  }

  // A closing scope stops accepting requests immediately, but keeps the root
  // blocked until its native presentation has actually gone away.
  invalidate(scope: string) {
    this.mounted.delete(scope)
    if (scope === ROOT_SCOPE) this.cancelAll()
    else this.cancelWhere(request => request.scope === scope)
  }

  dismissed(scope: string) {
    if (this.mounted.has(scope)) return
    useDialogStore.setState(({ scopes }) => ({ scopes: scopes.filter(s => s !== scope) }))
  }

  cancelAll() {
    this.cancelWhere(() => true)
    useDialogStore.setState(({ generation }) => ({ generation: generation + 1 }))
  }

  private cancelWhere(matches: (request: DialogRequest) => boolean) {
    for (const request of useDialogStore.getState().queue) {
      if (matches(request)) this.settle(request.id, null)
    }
  }

  private settle(id: number, value: string | null) {
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    useDialogStore.setState(({ queue }) => ({ queue: queue.filter(request => request.id !== id) }))
    pending.resolve(value)
  }

  answer(id: number, value: string | null) {
    const { queue, scopes } = useDialogStore.getState()
    const scope = scopes.at(-1) ?? ROOT_SCOPE
    const current = queue.find(request => request.scope === scope)
    if (current?.id !== id) return
    if (value !== null && !current.actions.some(action => action.id === value)) return
    this.settle(id, value)
  }

  private enqueue(scope: string, owner: symbol, options: ChooseOptions<string>): Promise<string | null> {
    const { actions, title, message } = options
    if (!actions.length || new Set(actions.map(action => action.id)).size !== actions.length) {
      return Promise.resolve(null)
    }
    const dedupeKey = options.dedupeKey ?? JSON.stringify([title, message, actions])
    // A second awaiting handler must not get a second affirmative result.
    if (useDialogStore.getState().queue.some(r => r.scope === scope && r.dedupeKey === dedupeKey)) {
      return Promise.resolve(null)
    }
    const id = ++this.nextId
    return new Promise(resolve => {
      this.pending.set(id, { owner, resolve })
      useDialogStore.setState(({ queue }) => ({
        queue: [...queue, { id, scope, title, message, actions, dedupeKey }],
      }))
    })
  }

  client(scope: string, generation: number | null = useDialogStore.getState().generation) {
    const owner = Symbol()
    let active = true
    const isCurrent = () => active && this.mounted.has(scope) &&
      (generation === null || generation === useDialogStore.getState().generation)

    const dialog: DialogClient = {
      isCurrent,
      alert: async options => {
        if (!isCurrent()) return
        await this.enqueue(scope, owner, {
          ...options,
          actions: [{ id: 'close', label: i18n.t('common:button.close') }],
        })
      },
      confirm: async options => {
        if (!isCurrent()) return false
        const result = await this.enqueue(scope, owner, {
          ...options,
          actions: [
            { id: 'cancel', label: options.cancelLabel ?? i18n.t('common:button.cancel'), variant: 'secondary' },
            { id: 'confirm', label: options.confirmLabel ?? i18n.t('common:button.confirm'), variant: options.destructive ? 'destructive' : 'primary' },
          ],
        })
        return result === 'confirm' && isCurrent()
      },
      choose: async options => {
        if (!isCurrent()) return null
        const result = await this.enqueue(scope, owner, options)
        return isCurrent() ? options.actions.find(action => action.id === result)?.id ?? null : null
      },
    }
    return {
      dialog,
      connect: () => {
        active = true
        return () => {
          active = false
          this.cancelWhere(request => this.pending.get(request.id)?.owner === owner)
        }
      },
    }
  }
}

export const dialogManager = new DialogManager()
/** For non-React callers. Components should use useDialog for automatic cancellation. */
export const dialog = dialogManager.client(ROOT_SCOPE, null).dialog
