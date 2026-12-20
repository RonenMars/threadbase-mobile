import type { AlertButtonVariant } from '@/types/alerts'

export interface DialogOptions {
  title: string
  message?: string
  /** Distinguish identical copy for different targets within one presentation. */
  dedupeKey?: string
}

export interface ConfirmOptions extends DialogOptions {
  confirmLabel?: string
  cancelLabel?: string
  destructive?: boolean
}

export interface DialogChoice<Id extends string = string> {
  id: Id
  label: string
  variant?: AlertButtonVariant
}

export interface ChooseOptions<Id extends string> extends DialogOptions {
  actions: readonly DialogChoice<Id>[]
}

export interface DialogClient {
  alert(options: DialogOptions): Promise<void>
  confirm(options: ConfirmOptions): Promise<boolean>
  choose<const Id extends string>(options: ChooseOptions<Id>): Promise<Id | null>
  /** Recheck after an asynchronous operation outside the dialog, e.g. Face ID. */
  isCurrent(): boolean
}

export interface DialogRequest extends ChooseOptions<string> {
  id: number
  scope: string
}
