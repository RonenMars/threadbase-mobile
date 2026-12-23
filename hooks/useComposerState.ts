import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AppState, Keyboard, Linking, Platform } from 'react-native'
import { useTranslation } from 'react-i18next'
import { onlineManager } from '@tanstack/react-query'
import { ExpoSpeechRecognitionModule } from 'expo-speech-recognition'
import { useVoiceInput } from '@/hooks/useVoiceInput'
import { useRenameSession } from '@/hooks/useSessionName'
import { cleanFirstMessage, isRejectedTitle } from '@/lib/displayTitle'
import {
  pickFromCamera,
  pickFromLibraryMulti,
  pickFromFiles,
  readWebFile,
  uploadAttachment,
  type ComposerAttachment,
} from '@/services/uploads'
import { lendComposerFocus, returnComposerFocus } from '@/hooks/useComposerFocus'
import { useDraftsStore } from '@/stores/drafts'
import { attachmentDraftKey, useAttachmentDraftsStore } from '@/stores/attachmentDrafts'
import { useSettingsStore } from '@/stores/settings'
import { useSessionNamesStore } from '@/stores/sessionNames'
import { AuthError, NetworkError, NotFoundError } from '@/services/api-client'
import type { SlashCommand } from '@/constants/slashCommands'
import { escapeMentionPath } from '@/lib/mentionToken'
import { quoteAsMarkdown } from '@/lib/messageText'
import { sendTapMark } from '@/lib/sendTrace'

export interface UseComposerStateOptions {
  serverId: string
  sessionId: string
  onSend: (payload: string, optimisticText: string) => void | Promise<void>
}

export interface ComposerState {
  inputText: string
  handleInputChange: (text: string) => void
  /** `text` overrides the composer's own text (used to send a prompt suggestion as-is). */
  handleSend: (text?: string) => void
  slashBoardVisible: boolean
  setSlashBoardVisible: (v: boolean) => void
  pendingArgCommand: SlashCommand | null
  setPendingArgCommand: (c: SlashCommand | null) => void
  handleSlashCommandSelect: (command: SlashCommand) => void
  handleSlashArgConfirm: (command: SlashCommand, arg: string) => void
  attachments: ComposerAttachment[]
  isUploading: boolean
  attachError: string | null
  handleAttach: () => void
  /** Web: upload files pasted into the input. */
  attachFiles: (files: File[]) => void
  cancelUpload: () => void
  removeAttachment: (id: string) => void
  voice: { listening: boolean; start: () => Promise<void>; stop: () => void }
  micGranted: boolean
  handleToggleMic: () => Promise<void>
  /** A message quoted from the transcript, sent as a `>` block ahead of the next prompt. */
  quote: string | null
  setQuote: (quote: string | null) => void
}

const NO_ATTACHMENTS: ComposerAttachment[] = []

export function useComposerState({ serverId, sessionId, onSend }: UseComposerStateOptions): ComposerState {
  const { t } = useTranslation('common')
  const { t: tConversation } = useTranslation('conversation')
  const [inputText, setInputText] = useState('')
  // ponytail: screen-local, so a quote is dropped on leaving the session; store-back it like attachments if that bites.
  const [quote, setQuote] = useState<string | null>(null)
  // Store-backed so attachments survive leaving the session, like the draft text. An upload that
  // finishes after the screen unmounted still lands on the session it was picked for.
  const attachmentKey = attachmentDraftKey(serverId, sessionId)
  const attachments = useAttachmentDraftsStore((s) => s.byKey[attachmentKey]) ?? NO_ATTACHMENTS
  const setAttachments = (fn: (prev: ComposerAttachment[]) => ComposerAttachment[]) =>
    useAttachmentDraftsStore.getState().update(attachmentKey, fn)
  const [isUploading, setIsUploading] = useState(false)
  const [attachError, setAttachError] = useState<string | null>(null)
  const [slashBoardVisible, setSlashBoardVisible] = useState(false)
  const [pendingArgCommand, setPendingArgCommand] = useState<SlashCommand | null>(null)
  const [micGranted, setMicGranted] = useState(false)
  const sendingRef = useRef(false)
  const uploadAbortRef = useRef<AbortController | null>(null)
  const autoNameTriedRef = useRef(false)

  const setDraft = useDraftsStore((s) => s.setDraft)
  const clearDraft = useDraftsStore((s) => s.clearDraft)
  const hydrateDrafts = useDraftsStore((s) => s.hydrate)
  const getName = useSessionNamesStore((s) => s.getName)
  const { autoNameFromMessage } = useSettingsStore()
  const renameSession = useRenameSession(serverId)

  const voice = useVoiceInput({
    // Drafted like typed text, so a remount mid-dictation doesn't lose it.
    onTranscript: (text) => {
      setInputText(text)
      setDraft(serverId, sessionId, text)
    },
    contextualStrings: ['React', 'TypeScript', 'useEffect', 'Expo', 'TSX', 'Claude'],
  })

  const checkMicPermission = useCallback(async () => {
    const { granted } = await ExpoSpeechRecognitionModule.getPermissionsAsync()
    setMicGranted(granted)
  }, [])

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void checkMicPermission() }, [checkMicPermission])
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'active') checkMicPermission()
    })
    return () => sub.remove()
  }, [checkMicPermission])

  useEffect(() => {
    hydrateDrafts().then(() => {
      const draft = useDraftsStore.getState().getDraft(serverId, sessionId)
      if (draft) setInputText(draft)
    })
  }, [serverId, sessionId, hydrateDrafts])

  const buildPayload = (text: string): string | null => {
    const trimmed = text.trim()
    if (!trimmed && attachments.length === 0) return null
    // The streamer now sanitizes upload filenames; escaping covers legacy uploads.
    const refs = attachments.map((a) => `@${escapeMentionPath(a.path)}`).join(' ')
    return withQuote(refs && trimmed ? `${refs} ${trimmed}` : refs || trimmed)
  }

  const withQuote = (body: string) => (quote ? `${quoteAsMarkdown(quote)}\n\n${body}` : body)

  const resetComposer = () => {
    setInputText('')
    setAttachments(() => [])
    setAttachError(null)
    setQuote(null)
    clearDraft(serverId, sessionId)
  }

  const sendAndReset = async (payload: string, optimisticText: string): Promise<boolean> => {
    if (sendingRef.current) {
      sendTapMark('composer.refused.alreadySending')
      return false
    }
    // react-query pauses a mutation while onlineManager reads offline, and a paused
    // mutateAsync never settles: the composer keeps its text, sendingRef stays set, and the
    // send replays later on reconnect. NetInfo and the WebSocket can disagree after a
    // foreground, so refuse here instead of awaiting a send that cannot start.
    if (!onlineManager.isOnline()) {
      sendTapMark('composer.refused.offline')
      Alert.alert(
        tConversation('connection.notConnectedTitle'),
        tConversation('connection.notConnectedMessage'),
      )
      return false
    }
    sendingRef.current = true
    // Every send path lands here. The transcript is already in the payload, so any
    // later recognition result would only refill the composer being cleared.
    if (voice.listening) voice.cancel()
    sendTapMark('composer.sendAndReset')
    try {
      await onSend(payload, optimisticText)
      sendTapMark('composer.onSend.resolved')
      resetComposer()
      sendTapMark('composer.reset')
      return true
    } catch {
      sendTapMark('composer.send.failed')
      return false
    } finally {
      sendingRef.current = false
    }
  }

  const handleInputChange = (text: string) => {
    setInputText(text)
    setDraft(serverId, sessionId, text)
    // Off unless EXPO_PUBLIC_SLASH_COMMANDS=1 while the board has device issues (its arg sheet
    // renders without a backdrop). Every way into the board and its arg modal passes through here.
    setSlashBoardVisible(process.env.EXPO_PUBLIC_SLASH_COMMANDS === '1' && /^\/.{0,30}$/.test(text))
  }

  const handleSend = (override?: string) => {
    const text = (override ?? inputText).trim()
    const payload = buildPayload(text)
    if (!payload) return
    if (autoNameFromMessage && !autoNameTriedRef.current && !getName(serverId, sessionId)) {
      // The stored name is the user's words on one line; a greeting or a bare
      // path stores nothing and the row falls back to project · branch. Only
      // the first send is tried, so a later reply never becomes the name.
      autoNameTriedRef.current = true
      const autoName = cleanFirstMessage(text)
      if (!isRejectedTitle(autoName)) renameSession.mutate({ sessionId, name: autoName, origin: 'auto' })
    }
    return sendAndReset(payload, text ? withQuote(text) : payload)
  }

  const handleSlashCommandSelect = (command: SlashCommand) => {
    setSlashBoardVisible(false)
    if (command.needsArgs) {
      setInputText('')
      setPendingArgCommand(command)
      return
    }
    const payload = `/${command.id}`
    return sendAndReset(payload, payload)
  }

  const handleSlashArgConfirm = async (command: SlashCommand, arg: string) => {
    const payload = `/${command.id} ${arg}`
    const sent = await sendAndReset(payload, payload)
    if (sent) setPendingArgCommand(null)
  }

  // A refused credential is the one failure whose remedy the user can act on, and the two
  // remedies are not interchangeable — mirrors authRemedy in app/backup-restore.tsx (#706).
  // NetworkError/NotFoundError carry internal ids and API routes in their message, so they
  // get a plain translated fallback instead of rendering err.message.
  const attachErrorMessage = useCallback(
    (err: unknown): string => {
      if (err instanceof AuthError) {
        return err.credential === 'device' ? t('error.authDeviceRevoked') : t('error.authKeyRejected')
      }
      if (err instanceof NetworkError || err instanceof NotFoundError) return t('error.attachFailed')
      return err instanceof Error ? err.message : t('error.attachFailed')
    },
    [t],
  )

  const runUpload = async (source: 'camera' | 'library' | 'files' | File[]) => {
    setAttachError(null)
    try {
      let images: Awaited<ReturnType<typeof pickFromLibraryMulti>>
      if (Array.isArray(source)) {
        images = await Promise.all(source.map(readWebFile))
      } else if (source === 'camera') {
        const single = await pickFromCamera()
        if (!single) return
        images = [single]
      } else if (source === 'library') {
        images = await pickFromLibraryMulti()
        if (images.length === 0) return
      } else {
        images = await pickFromFiles()
        if (images.length === 0) return
      }
      const controller = new AbortController()
      uploadAbortRef.current = controller
      setIsUploading(true)
      const uploaded = await Promise.all(
        images.map(async (img) => ({
          ...(await uploadAttachment(serverId, sessionId, img, controller.signal)),
          localUri: img.uri,
        })),
      )
      if (controller.signal.aborted) return
      setAttachments((prev) => [...prev, ...uploaded])
    } catch (err) {
      if (uploadAbortRef.current?.signal.aborted) return
      if (err instanceof Error && err.message === 'CAMERA_PERMISSION_BLOCKED') {
        Alert.alert(t('error.cameraAccessNeededTitle'), t('error.cameraAccessNeededMessage'), [
          { text: t('button.cancel'), style: 'cancel' },
          { text: t('button.openSettings'), onPress: () => Linking.openSettings() },
        ])
      } else if (err instanceof Error && err.message === 'CAMERA_PERMISSION_DENIED') {
        setAttachError(t('error.cameraPermissionDenied'))
      } else {
        setAttachError(attachErrorMessage(err))
      }
    } finally {
      uploadAbortRef.current = null
      setIsUploading(false)
    }
  }

  // A slow or unreachable server would otherwise hold the spinner, and the
  // attach button with it, until the request timed out.
  const cancelUpload = () => {
    uploadAbortRef.current?.abort()
  }

  // A composer sub-flow: the sheet and the picker borrow focus and hand it back,
  // so the user returns to the message they were writing.
  const handleAttach = () => {
    if (isUploading) return
    lendComposerFocus('attach')
    const pick = (source: 'camera' | 'library' | 'files') => async () => {
      await runUpload(source)
      returnComposerFocus('attach')
    }
    // Web has no Alert dialog, and the browser's own file chooser already covers
    // gallery and camera. It only opens inside this click, so nothing may await first.
    if (Platform.OS === 'web') {
      void pick('files')()
      return
    }
    Alert.alert(t('composer.attachTitle'), undefined, [
      { text: t('composer.takePhoto'), onPress: pick('camera') },
      { text: t('composer.chooseFromGallery'), onPress: pick('library') },
      { text: t('composer.chooseFiles'), onPress: pick('files') },
      { text: t('button.cancel'), style: 'cancel', onPress: () => returnComposerFocus('attach') },
    ])
  }

  const attachFiles = (files: File[]) => {
    if (!isUploading) void runUpload(files)
  }

  const removeAttachment = (attachmentId: string) => {
    setAttachments((prev) => prev.filter((a) => a.id !== attachmentId))
  }

  const handleToggleMic = async () => {
    if (voice.listening) return voice.stop()
    // Voice owns the value while it listens, and an editable keyboard over it
    // invites typing that the next transcript would overwrite. Stopping does not
    // bring the keyboard back: the transcript stays and the user taps to edit.
    Keyboard.dismiss()
    try {
      await voice.start()
      setMicGranted(true)
    } catch (err) {
      if (err instanceof Error && err.message === 'PERMISSION_DENIED') {
        setMicGranted(false)
        Alert.alert(t('composer.micAccessNeededTitle'), t('composer.micAccessNeededMessage'), [
          { text: t('button.cancel'), style: 'cancel' },
          { text: t('button.openSettings'), onPress: () => Linking.openSettings() },
        ])
      }
    }
  }

  return {
    inputText,
    handleInputChange,
    handleSend,
    slashBoardVisible,
    setSlashBoardVisible,
    pendingArgCommand,
    setPendingArgCommand,
    handleSlashCommandSelect,
    handleSlashArgConfirm,
    attachments,
    isUploading,
    attachError,
    handleAttach,
    attachFiles,
    cancelUpload,
    removeAttachment,
    voice,
    micGranted,
    handleToggleMic,
    quote,
    setQuote,
  }
}
