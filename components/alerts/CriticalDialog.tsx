import { Dialog, type DialogProps } from '@/components/dialogs/Dialog'

export type { DialogActionProps as CriticalAction } from '@/components/dialogs/DialogAction'

export function CriticalDialog({ level = 'critical', testID = 'critical-dialog', ...props }: DialogProps) {
  return <Dialog {...props} level={level} testID={testID} />
}
