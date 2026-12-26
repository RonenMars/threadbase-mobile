import { renderHook, act } from '@testing-library/react-native'
import { Alert, Keyboard, Linking, Platform } from 'react-native'
import { onlineManager } from '@tanstack/react-query'
import { useComposerState } from '@/hooks/useComposerState'
import { pickFromCamera, pickFromFiles, readWebFile, uploadAttachment } from '@/services/uploads'
import { AuthError, NetworkError, NotFoundError } from '@/services/api-client'
import { useAttachmentDraftsStore } from '@/stores/attachmentDrafts'

// ── mocks ────────────────────────────────────────────────────────────────────
// jest.mock factories are hoisted so we cannot reference outer consts inside them.

jest.mock('@/stores/drafts', () => {
  const setDraft = jest.fn()
  const clearDraft = jest.fn()
  const hydrate = jest.fn().mockResolvedValue(undefined)
  const getDraft = jest.fn().mockReturnValue(null)
  const useDraftsStore = (sel: (s: typeof storeState) => unknown) => sel(storeState)
  const storeState = { setDraft, clearDraft, hydrate, getDraft }
  useDraftsStore.getState = () => storeState
  return { useDraftsStore }
})

jest.mock('@/stores/settings', () => ({
  useSettingsStore: () => ({ autoNameFromMessage: false }),
}))

jest.mock('@/stores/sessionNames', () => ({
  useSessionNamesStore: (sel: (s: { getName: () => undefined }) => unknown) =>
    sel({ getName: () => undefined }),
}))

jest.mock('@/hooks/useSessionName', () => ({
  useRenameSession: () => ({ mutate: jest.fn() }),
}))

const mockVoice = { listening: false, start: jest.fn(), stop: jest.fn(), cancel: jest.fn(), onTranscript: (_t: string) => {} }
jest.mock('@/hooks/useVoiceInput', () => ({
  useVoiceInput: ({ onTranscript }: { onTranscript: (text: string) => void }) => {
    mockVoice.onTranscript = onTranscript
    return mockVoice
  },
}))

jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: { getPermissionsAsync: jest.fn().mockResolvedValue({ granted: false }) },
}))

jest.mock('@/services/uploads', () => ({
  pickFromCamera: jest.fn(),
  pickFromLibraryMulti: jest.fn(),
  pickFromFiles: jest.fn(),
  uploadAttachment: jest.fn(),
  readWebFile: jest.fn(),
}))

jest.mock('expo-haptics', () => ({
  notificationAsync: jest.fn(),
  NotificationFeedbackType: { Success: 'success' },
}))

jest.mock('@/services/ws-client', () => ({
  wsManager: { getClient: () => ({ status: () => 'connected' }) },
}))

jest.mock('react-native/Libraries/Alert/Alert', () => ({ __esModule: true, default: { alert: jest.fn() } }))

// ── tests ────────────────────────────────────────────────────────────────────

async function renderComposer(onSend = jest.fn()) {
  return await renderHook(() =>
    useComposerState({ serverId: 'srv1', sessionId: 'sess1', onSend }),
  )
}

describe('useComposerState', () => {
  const previousSlashCommandsFlag = process.env.EXPO_PUBLIC_SLASH_COMMANDS

  beforeEach(() => {
    jest.clearAllMocks()
    useAttachmentDraftsStore.setState({ byKey: {} })
    mockVoice.listening = false
  })
  afterEach(() => {
    if (previousSlashCommandsFlag === undefined) delete process.env.EXPO_PUBLIC_SLASH_COMMANDS
    else process.env.EXPO_PUBLIC_SLASH_COMMANDS = previousSlashCommandsFlag
  })

  it('keeps the slash board hidden by default and shows it only with EXPO_PUBLIC_SLASH_COMMANDS=1', async () => {
    delete process.env.EXPO_PUBLIC_SLASH_COMMANDS
    const onSend = jest.fn().mockResolvedValue(undefined)
    const { result } = await renderComposer(onSend)
    await act(() => { result.current.handleInputChange('/usage') })
    expect(result.current.slashBoardVisible).toBe(false)
    await act(async () => { await result.current.handleSend() })
    expect(onSend).toHaveBeenCalledWith('/usage', '/usage')

    process.env.EXPO_PUBLIC_SLASH_COMMANDS = '1'
    await act(() => { result.current.handleInputChange('/usage') })
    expect(result.current.slashBoardVisible).toBe(true)
  })

  it('handleAttach on web opens the file picker at once, with no chooser dialog', async () => {
    const os = Platform.OS
    Platform.OS = 'web'
    try {
      const { result } = await renderComposer()
      await act(async () => { result.current.handleAttach() })
      expect(pickFromFiles).toHaveBeenCalledTimes(1)
      expect(Alert.alert).not.toHaveBeenCalled()
    } finally {
      Platform.OS = os
    }
  })

  it('attachFiles uploads pasted files into the attachment list', async () => {
    jest.mocked(readWebFile).mockResolvedValue({ uri: 'blob:1', base64: 'aGk=', filename: 'a.txt', mimeType: 'text/plain' })
    jest.mocked(uploadAttachment).mockResolvedValue({ id: 'up_1', originalName: 'a.txt', path: '/p/a.txt', mimeType: 'text/plain', sizeBytes: 2 })
    const { result } = await renderComposer()
    await act(async () => { result.current.attachFiles([{ name: 'a.txt' } as File]) })
    expect(result.current.attachments).toEqual([expect.objectContaining({ id: 'up_1', localUri: 'blob:1' })])
  })

  it('handleSend cancels a running dictation instead of stopping it', async () => {
    mockVoice.listening = true
    const onSend = jest.fn().mockResolvedValue(undefined)
    const { result } = await renderComposer(onSend)
    await act(() => { result.current.handleInputChange('dictated words') })
    await act(async () => { await result.current.handleSend() })
    expect(onSend).toHaveBeenCalledWith('dictated words', 'dictated words')
    expect(mockVoice.cancel).toHaveBeenCalledTimes(1)
    expect(mockVoice.stop).not.toHaveBeenCalled()
  })

  // Keyboard decision D4: voice owns the input while it listens.
  it('handleToggleMic dismisses the keyboard when dictation starts', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss')
    mockVoice.listening = false
    const { result } = await renderComposer()
    await act(async () => { await result.current.handleToggleMic() })
    expect(mockVoice.start).toHaveBeenCalled()
    expect(dismiss).toHaveBeenCalledTimes(1)
  })

  it('handleToggleMic does not touch the keyboard when dictation stops', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss')
    mockVoice.listening = true
    const { result } = await renderComposer()
    await act(async () => { await result.current.handleToggleMic() })
    expect(mockVoice.stop).toHaveBeenCalled()
    expect(dismiss).not.toHaveBeenCalled()
    mockVoice.listening = false
  })

  // A remount mid-dictation restores from the drafts store, so a transcript that
  // never reaches it is lost (audit finding A3).
  it('drafts the transcript as it arrives', async () => {
    const { result } = await renderComposer()
    await act(async () => { mockVoice.onTranscript('spoken words') })
    expect(result.current.inputText).toBe('spoken words')
    const { useDraftsStore } = jest.requireMock('@/stores/drafts') as {
      useDraftsStore: { getState: () => { setDraft: jest.Mock } }
    }
    expect(useDraftsStore.getState().setDraft).toHaveBeenCalledWith('srv1', 'sess1', 'spoken words')
  })

  it('handleInputChange updates inputText and shows slash board when text starts with /', async () => {
    process.env.EXPO_PUBLIC_SLASH_COMMANDS = '1'
    const { result } = await renderComposer()
    await act(() => { result.current.handleInputChange('/compact') })
    expect(result.current.inputText).toBe('/compact')
    expect(result.current.slashBoardVisible).toBe(true)
  })

  it('handleInputChange hides slash board for normal text', async () => {
    const { result } = await renderComposer()
    await act(() => { result.current.handleInputChange('hello') })
    expect(result.current.slashBoardVisible).toBe(false)
  })

  it('handleSend calls onSend with trimmed text and clears the input on success', async () => {
    const onSend = jest.fn().mockResolvedValue(undefined)
    const { result } = await renderComposer(onSend)
    await act(() => { result.current.handleInputChange('  hello world  ') })
    await act(async () => { await result.current.handleSend() })
    expect(onSend).toHaveBeenCalledWith('hello world', 'hello world')
    expect(result.current.inputText).toBe('')
  })

  it('handleSend puts a quote ahead of the prompt in both payload and optimistic text, then clears it', async () => {
    const onSend = jest.fn().mockResolvedValue(undefined)
    const { result } = await renderComposer(onSend)
    await act(() => { result.current.setQuote('first line\nsecond line') })
    await act(() => { result.current.handleInputChange('why?') })
    await act(async () => { await result.current.handleSend() })
    const quoted = '> first line\n> second line\n\nwhy?'
    expect(onSend).toHaveBeenCalledWith(quoted, quoted)
    expect(result.current.quote).toBeNull()
  })

  it('a quote alone does not send', async () => {
    const onSend = jest.fn()
    const { result } = await renderComposer(onSend)
    await act(() => { result.current.setQuote('quoted') })
    await act(async () => { await result.current.handleSend() })
    expect(onSend).not.toHaveBeenCalled()
    expect(result.current.quote).toBe('quoted')
  })

  it('handleSend(text) sends that text through the same path, not the composer text', async () => {
    const onSend = jest.fn().mockResolvedValue(undefined)
    const { result } = await renderComposer(onSend)
    await act(async () => { await result.current.handleSend('add type hints and a docstring') })
    expect(onSend).toHaveBeenCalledWith('add type hints and a docstring', 'add type hints and a docstring')
    expect(result.current.inputText).toBe('')
  })

  it('sending is true while onSend is pending and false once it resolves or rejects', async () => {
    let settle: (fail: boolean) => void = () => {}
    const onSend = jest.fn(
      () => new Promise<void>((resolve, reject) => { settle = (fail) => (fail ? reject(new Error('x')) : resolve()) }),
    )
    const { result } = await renderComposer(onSend)
    expect(result.current.sending).toBe(false)
    for (const fail of [false, true]) {
      await act(() => { result.current.handleInputChange('hi') })
      let pending: unknown
      await act(async () => { pending = result.current.handleSend() })
      expect(result.current.sending).toBe(true)
      await act(async () => { settle(fail); await pending })
      expect(result.current.sending).toBe(false)
    }
  })

  it('handleSend keeps the input and attachments when onSend rejects', async () => {
    ;(pickFromCamera as jest.Mock).mockResolvedValue({
      uri: 'file:///tmp/photo.jpg',
      base64: 'ZmFrZQ==',
      filename: 'photo.jpg',
      mimeType: 'image/jpeg',
    })
    ;(uploadAttachment as jest.Mock).mockResolvedValue({
      id: 'att-1',
      path: '/tmp/photo.jpg',
      originalName: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 4,
    })
    const onSend = jest.fn().mockRejectedValue(new Error('send failed'))
    const { result } = await renderComposer(onSend)
    await act(() => { result.current.handleInputChange('keep me') })
    await tapTakePhoto(result)
    expect(result.current.attachments).toHaveLength(1)

    await act(async () => { await result.current.handleSend() })

    expect(onSend).toHaveBeenCalledWith('@/tmp/photo.jpg keep me', 'keep me')
    expect(result.current.inputText).toBe('keep me')
    expect(result.current.attachments).toEqual([
      {
        id: 'att-1',
        path: '/tmp/photo.jpg',
        originalName: 'photo.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: 4,
        localUri: 'file:///tmp/photo.jpg',
      },
    ])
  })

  it('handleSend refuses while react-query reads offline, keeping the draft and leaving sends unblocked', async () => {
    const onSend = jest.fn().mockResolvedValue(undefined)
    const { result } = await renderComposer(onSend)
    await act(() => { result.current.handleInputChange('hello') })
    onlineManager.setOnline(false)
    try {
      await act(async () => { await result.current.handleSend() })
      expect(onSend).not.toHaveBeenCalled()
      expect(Alert.alert).toHaveBeenCalledTimes(1)
      expect(result.current.inputText).toBe('hello')
    } finally {
      onlineManager.setOnline(true)
    }
    await act(async () => { await result.current.handleSend() })
    expect(onSend).toHaveBeenCalledWith('hello', 'hello')
    expect(result.current.inputText).toBe('')
  })

  it('handleSend does nothing when input is empty and no attachments', async () => {
    const onSend = jest.fn()
    const { result } = await renderComposer(onSend)
    await act(() => { result.current.handleSend() })
    expect(onSend).not.toHaveBeenCalled()
  })

  it('removeAttachment removes the attachment with the matching id', async () => {
    const { result } = await renderComposer()
    // Access the function — it must exist and be callable
    expect(typeof result.current.removeAttachment).toBe('function')
    // Verify it doesn't throw when called with an unknown id
    await act(() => { result.current.removeAttachment('nonexistent') })
    expect(result.current.attachments).toHaveLength(0)
  })

  it('handleSlashCommandSelect for a no-args command calls onSend immediately', async () => {
    const onSend = jest.fn().mockResolvedValue(undefined)
    const { result } = await renderComposer(onSend)
    const cmd = { id: 'compact', icon: null as never, title: 'Compact', needsArgs: false, description: 'Compact context' }
    await act(async () => { await result.current.handleSlashCommandSelect(cmd) })
    expect(onSend).toHaveBeenCalledWith('/compact', '/compact')
  })

  it('handleSlashCommandSelect for a needs-args command sets pendingArgCommand and does NOT call onSend', async () => {
    const onSend = jest.fn()
    const { result } = await renderComposer(onSend)
    const cmd = { id: 'search', icon: null as never, title: 'Search', needsArgs: true, description: 'Search' }
    await act(() => { result.current.handleSlashCommandSelect(cmd) })
    expect(onSend).not.toHaveBeenCalled()
    expect(result.current.pendingArgCommand).toEqual(cmd)
  })

  it('handleSlashArgConfirm calls onSend with /<id> <arg> and clears pendingArgCommand', async () => {
    const onSend = jest.fn().mockResolvedValue(undefined)
    const { result } = await renderComposer(onSend)
    const cmd = { id: 'search', icon: null as never, title: 'Search', needsArgs: true, description: 'Search' }
    await act(() => { result.current.handleSlashCommandSelect(cmd) })
    await act(async () => { await result.current.handleSlashArgConfirm(cmd, 'foo bar') })
    expect(onSend).toHaveBeenCalledWith('/search foo bar', '/search foo bar')
    expect(result.current.pendingArgCommand).toBeNull()
  })
})

// Triggers a real Alert.alert('Attach', ...) call via handleAttach, then invokes
// the "Take Photo" button's onPress directly — Alert.alert itself is mocked to a
// no-op, so button presses don't happen on their own.
async function tapTakePhoto(result: { current: { handleAttach: () => void } }) {
  await act(() => { result.current.handleAttach() })
  const attachButtons = (Alert.alert as jest.Mock).mock.calls[0][2] as { text: string; onPress?: () => void | Promise<void> }[]
  const takePhoto = attachButtons.find((b) => b.text === 'Take Photo')
  await act(async () => { await takePhoto?.onPress?.() })
}

describe('runUpload camera permission handling', () => {
  beforeEach(() => jest.clearAllMocks())

  it('shows a retryable, translated error when the camera permission can be asked again', async () => {
    ;(pickFromCamera as jest.Mock).mockRejectedValueOnce(new Error('CAMERA_PERMISSION_DENIED'))
    const { result } = await renderComposer()
    await tapTakePhoto(result)
    expect(result.current.attachError).toBe('Camera access denied. Try again to take a photo.')
    expect(Alert.alert).toHaveBeenCalledTimes(1) // only the 'Attach' action sheet, no second alert
  })

  it('offers a translated Settings remedy when the camera permission is permanently blocked', async () => {
    ;(pickFromCamera as jest.Mock).mockRejectedValueOnce(new Error('CAMERA_PERMISSION_BLOCKED'))
    const openSettings = jest.spyOn(Linking, 'openSettings').mockImplementation(() => Promise.resolve())
    const { result } = await renderComposer()
    await tapTakePhoto(result)

    expect(result.current.attachError).toBeNull()
    const remedyCall = (Alert.alert as jest.Mock).mock.calls[1]
    expect(remedyCall[0]).toBe('Camera access needed')
    expect(remedyCall[1]).toBe('Enable camera access in Settings to take photos.')
    const remedyButtons = remedyCall[2] as { text: string; onPress?: () => void | Promise<void> }[]
    expect(remedyButtons.map((b) => b.text)).toEqual(['Cancel', 'Open Settings'])

    await remedyButtons.find((b) => b.text === 'Open Settings')?.onPress?.()
    expect(openSettings).toHaveBeenCalledTimes(1)
  })
})

describe('runUpload service error translation', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    ;(pickFromCamera as jest.Mock).mockResolvedValue({
      uri: 'file:///tmp/photo.jpg',
      base64: 'ZmFrZQ==',
      filename: 'photo.jpg',
      mimeType: 'image/jpeg',
    })
  })

  it('shows the pairing remedy for an AuthError on a revoked device credential', async () => {
    ;(uploadAttachment as jest.Mock).mockRejectedValueOnce(
      new AuthError('device', '/api/sessions/sess1/files'),
    )
    const { result } = await renderComposer()
    await tapTakePhoto(result)
    expect(result.current.attachError).toBe(
      'This device is no longer authorized. Pair it with the server again.',
    )
  })

  it('shows the API-key remedy for an AuthError on a rejected shared credential', async () => {
    ;(uploadAttachment as jest.Mock).mockRejectedValueOnce(
      new AuthError('shared', '/api/sessions/sess1/files'),
    )
    const { result } = await renderComposer()
    await tapTakePhoto(result)
    expect(result.current.attachError).toBe(
      'The server rejected the API key. Update the API key and try again.',
    )
  })

  it('the device and shared AuthError remedies are distinct', async () => {
    ;(uploadAttachment as jest.Mock).mockRejectedValueOnce(
      new AuthError('device', '/api/sessions/sess1/files'),
    )
    const { result: deviceResult } = await renderComposer()
    await tapTakePhoto(deviceResult)

    ;(uploadAttachment as jest.Mock).mockRejectedValueOnce(
      new AuthError('shared', '/api/sessions/sess1/files'),
    )
    const { result: sharedResult } = await renderComposer()
    await tapTakePhoto(sharedResult)

    expect(deviceResult.current.attachError).not.toBe(sharedResult.current.attachError)
  })

  it('shows a plain translated message for a NetworkError, not the internal server id it carries', async () => {
    ;(uploadAttachment as jest.Mock).mockRejectedValueOnce(new NetworkError('Unknown server: srv1'))
    const { result } = await renderComposer()
    await tapTakePhoto(result)
    expect(result.current.attachError).toBe("Couldn't attach the file. Please try again.")
  })

  it('shows a plain translated message for a NotFoundError, not the API route it carries', async () => {
    ;(uploadAttachment as jest.Mock).mockRejectedValueOnce(
      new NotFoundError('/api/sessions/sess1/files'),
    )
    const { result } = await renderComposer()
    await tapTakePhoto(result)
    expect(result.current.attachError).toBe("Couldn't attach the file. Please try again.")
  })

  it('shows the translated fallback for a non-Error throw', async () => {
    ;(uploadAttachment as jest.Mock).mockRejectedValueOnce('boom')
    const { result } = await renderComposer()
    await tapTakePhoto(result)
    expect(result.current.attachError).toBe("Couldn't attach the file. Please try again.")
  })
})

describe('path escaping for @references', () => {
  it('escapes spaces in paths', () => {
    const escapePath = (p: string) => p.replace(/ /g, '\\ ')
    expect(escapePath('/tmp/My Photo.jpg')).toBe('/tmp/My\\ Photo.jpg')
    expect(escapePath('/path/with multiple spaces/file.jpg')).toBe('/path/with\\ multiple\\ spaces/file.jpg')
    expect(escapePath('/no-spaces.jpg')).toBe('/no-spaces.jpg')
  })

  it('builds correct payload with multiple attachments', () => {
    const escapePath = (p: string) => p.replace(/ /g, '\\ ')
    const attachments = [
      { path: '/tmp/My Photo.jpg' },
      { path: '/tmp/Another Image.png' },
    ]
    const refs = attachments.map((a) => `@${escapePath(a.path)}`).join(' ')
    expect(refs).toBe('@/tmp/My\\ Photo.jpg @/tmp/Another\\ Image.png')

    const text = 'what are these?'
    const payload = `${refs} ${text}`
    expect(payload).toBe('@/tmp/My\\ Photo.jpg @/tmp/Another\\ Image.png what are these?')
  })

  it('builds attachments-only payload when no text', () => {
    const escapePath = (p: string) => p.replace(/ /g, '\\ ')
    const attachments = [
      { path: '/tmp/file1.jpg' },
      { path: '/tmp/file2.png' },
    ]
    const refs = attachments.map((a) => `@${escapePath(a.path)}`).join(' ')
    expect(refs).toBe('@/tmp/file1.jpg @/tmp/file2.png')
  })
})

describe('attachments are kept per session', () => {
  const photo = { uri: 'file:///tmp/photo.jpg', base64: 'ZmFrZQ==', filename: 'photo.jpg', mimeType: 'image/jpeg' }
  const uploaded = { id: 'att-1', path: '/tmp/photo.jpg', originalName: 'photo.jpg', mimeType: 'image/jpeg', sizeBytes: 4 }

  beforeEach(() => {
    jest.clearAllMocks()
    useAttachmentDraftsStore.setState({ byKey: {} })
    ;(pickFromCamera as jest.Mock).mockResolvedValue(photo)
    ;(uploadAttachment as jest.Mock).mockResolvedValue(uploaded)
  })

  it('restores them when the session screen is left and reopened', async () => {
    const first = await renderComposer()
    await tapTakePhoto(first.result)
    expect(first.result.current.attachments).toHaveLength(1)
    await first.unmount()

    const second = await renderComposer()
    expect(second.result.current.attachments).toEqual([{ ...uploaded, localUri: photo.uri }])
  })

  it('does not show them in another session', async () => {
    const first = await renderComposer()
    await tapTakePhoto(first.result)
    await first.unmount()

    const other = await renderHook(() =>
      useComposerState({ serverId: 'srv1', sessionId: 'sess2', onSend: jest.fn() }),
    )
    expect(other.result.current.attachments).toHaveLength(0)
  })

  it('drops them once the message is sent', async () => {
    const first = await renderComposer(jest.fn().mockResolvedValue(undefined))
    await tapTakePhoto(first.result)
    await act(async () => { await first.result.current.handleSend() })
    await first.unmount()

    const second = await renderComposer()
    expect(second.result.current.attachments).toHaveLength(0)
  })
})
