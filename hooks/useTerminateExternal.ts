import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'
import { useDialog } from '@/hooks/useDialog'
import { createApiForServer, NotFoundError } from '@/services/api-client'
import { queryClient } from '@/services/query-client'

/**
 * Terminate for an external session: the streamer SIGTERMs the
 * process that owns it, which is the user's own terminal session, so every
 * call confirms first. Returns the function that opens that confirmation.
 */
export function useTerminateExternal(serverId: string, sessionId: string): () => void {
  const { t } = useTranslation(['sessions', 'common'])
  const dialog = useDialog(JSON.stringify([serverId, sessionId]))

  return useCallback(() => {
    const run = async () => {
      try {
        await createApiForServer(serverId).post(`/api/sessions/${sessionId}/terminate`)
      } catch (err) {
        // A 404 means the process is already gone: what was asked for.
        if (!(err instanceof NotFoundError)) {
          void dialog.alert({ title: t('terminateExternal.failed'), message: err instanceof Error ? err.message : String(err) })
          return
        }
      }
      void queryClient.invalidateQueries({ queryKey: ['sessions'] })
      void queryClient.invalidateQueries({ queryKey: ['conversation', serverId, sessionId] })
    }
    void dialog.confirm({
      title: t('terminateExternal.title'),
      message: t('terminateExternal.body'),
      confirmLabel: t('terminateExternal.confirm'),
      destructive: true,
      dedupeKey: `terminate:${serverId}:${sessionId}`,
    }).then((confirmed) => {
      if (confirmed) void run()
    })
  }, [dialog, serverId, sessionId, t])
}
