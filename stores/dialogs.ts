import { create } from 'zustand'
import type { DialogRequest } from '@/types/dialogs'

interface DialogState {
  queue: readonly DialogRequest[]
  scopes: readonly string[]
  rootPresented: boolean
  generation: number
}

// Transient presentation data only. Resolvers and caller lifetimes live in the manager.
export const useDialogStore = create<DialogState>(() => ({
  queue: [],
  scopes: [],
  rootPresented: false,
  generation: 0,
}))
