import { dialogManager, ROOT_SCOPE } from '@/services/dialog-manager'
import type { DialogClient } from '@/types/dialogs'
import * as LocalAuthentication from 'expo-local-authentication'
import i18n from '@/lib/i18n'

/**
 * Confirm a change that disables Claude's permission prompts.
 *
 * Two tiers, by design:
 *   - Biometrics enrolled  → the OS prompt (Face/Touch ID or device passcode)
 *     gates the change, so someone holding an unlocked phone still can't flip it.
 *   - Not enrolled         → a plain Approve/Cancel alert. Weaker, but the only
 *     thing available; the point is that it can never happen without an
 *     explicit, informed tap.
 *
 * Returns true only on an affirmative confirmation. Any error, cancel or
 * dismissal returns false — this must fail closed.
 */
export async function confirmDangerousChange(
  message: string,
  dialog: DialogClient = dialogManager.client(ROOT_SCOPE).dialog,
): Promise<boolean> {
  const title = i18n.t('servers:claudeFlags.confirmTitle')
  try {
    const enrolled = await LocalAuthentication.isEnrolledAsync()
    const acknowledged = await dialog.confirm({
      title,
      message,
      confirmLabel: enrolled
        ? i18n.t('servers:claudeFlags.confirmContinue')
        : i18n.t('servers:claudeFlags.confirmApprove'),
      destructive: true,
    })
    if (!acknowledged || !dialog.isCurrent()) return false
    if (!enrolled) return true

    const result = await LocalAuthentication.authenticateAsync({
      promptMessage: title,
      cancelLabel: i18n.t('common:button.cancel'),
      disableDeviceFallback: false,
    })
    return result.success && dialog.isCurrent()
  } catch {
    // A failed enrollment check is not evidence that biometrics are absent.
    return false
  }
}
