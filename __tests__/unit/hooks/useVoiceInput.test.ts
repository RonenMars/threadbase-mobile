import { renderHook, act } from '@testing-library/react-native'
import { Platform } from 'react-native'
import * as Device from 'expo-device'
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition'
import { useVoiceInput } from '@/hooks/useVoiceInput'
import { useSettingsStore } from '@/stores/settings'

const requestPermissions = ExpoSpeechRecognitionModule.requestPermissionsAsync as jest.Mock
const startModule = ExpoSpeechRecognitionModule.start as jest.Mock
const stopModule = ExpoSpeechRecognitionModule.stop as jest.Mock
const abortModule = ExpoSpeechRecognitionModule.abort as jest.Mock
const onEvent = useSpeechRecognitionEvent as jest.Mock
const supportsOnDevice = ExpoSpeechRecognitionModule.supportsOnDeviceRecognition as jest.Mock

type Handler = (e: any) => void
let handlers: Record<string, Handler[]> = {}

function fireEvent(name: string, payload: any) {
  for (const h of handlers[name] ?? []) h(payload)
}

beforeEach(() => {
  handlers = {}
  onEvent.mockImplementation((name: string, handler: Handler) => {
    handlers[name] = handlers[name] ?? []
    handlers[name].push(handler)
  })
  requestPermissions.mockReset()
  startModule.mockReset()
  stopModule.mockReset()
  abortModule.mockReset()
})

describe('useVoiceInput', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('start() requests permission and sets listening=true on grant', async () => {
    requestPermissions.mockResolvedValue({ granted: true })
    const onTranscript = jest.fn()
    const { result } = await renderHook(() => useVoiceInput({ onTranscript }))

    expect(result.current.listening).toBe(false)
    await act(async () => {
      await result.current.start()
    })

    expect(requestPermissions).toHaveBeenCalledTimes(1)
    expect(startModule).toHaveBeenCalledTimes(1)
    expect(result.current.listening).toBe(true)
  })

  it('start() throws VOICE_UNAVAILABLE on a simulator without invoking native start', async () => {
    const isDeviceSpy = jest.spyOn(Device, 'isDevice', 'get').mockReturnValue(false)
    const onTranscript = jest.fn()
    const { result } = await renderHook(() => useVoiceInput({ onTranscript }))

    await act(async () => {
      await expect(result.current.start()).rejects.toThrow('VOICE_UNAVAILABLE')
    })

    expect(requestPermissions).not.toHaveBeenCalled()
    expect(startModule).not.toHaveBeenCalled()
    expect(result.current.listening).toBe(false)
    isDeviceSpy.mockRestore()
  })

  it('start() throws PERMISSION_DENIED when not granted', async () => {
    requestPermissions.mockResolvedValue({ granted: false })
    const onTranscript = jest.fn()
    const { result } = await renderHook(() => useVoiceInput({ onTranscript }))

    await act(async () => {
      await expect(result.current.start()).rejects.toThrow('PERMISSION_DENIED')
    })

    expect(startModule).not.toHaveBeenCalled()
    expect(result.current.listening).toBe(false)
  })

  it('stop() flips listening=false', async () => {
    requestPermissions.mockResolvedValue({ granted: true })
    const { result } = await renderHook(() => useVoiceInput({ onTranscript: jest.fn() }))

    await act(async () => {
      await result.current.start()
    })
    expect(result.current.listening).toBe(true)

    await act(() => {
      result.current.stop()
    })

    expect(stopModule).toHaveBeenCalled()
    expect(result.current.listening).toBe(false)
  })

  // stop() asks for a final result, which would refill a composer that was just
  // sent and cleared; cancel() must abort and drop anything still in flight.
  it('cancel() aborts without a final result and ignores results already in flight', async () => {
    requestPermissions.mockResolvedValue({ granted: true })
    const onTranscript = jest.fn()
    const { result } = await renderHook(() => useVoiceInput({ onTranscript }))

    await act(async () => {
      await result.current.start()
    })
    await act(() => {
      result.current.cancel()
    })
    await act(() => {
      fireEvent('result', { results: [{ transcript: 'late words' }] })
    })

    expect(abortModule).toHaveBeenCalledTimes(1)
    expect(stopModule).not.toHaveBeenCalled()
    expect(result.current.listening).toBe(false)
    expect(onTranscript).not.toHaveBeenCalled()
  })

  it("'result' event invokes onTranscript with the first alternative's transcript", async () => {
    requestPermissions.mockResolvedValue({ granted: true })
    const onTranscript = jest.fn()
    const { result } = await renderHook(() => useVoiceInput({ onTranscript }))

    await act(async () => {
      await result.current.start()
    })

    await act(() => {
      fireEvent('result', { results: [{ transcript: 'hello world' }] })
    })

    expect(onTranscript).toHaveBeenCalledWith('hello world')
  })

  it("'end' event flips listening=false", async () => {
    requestPermissions.mockResolvedValue({ granted: true })
    const { result } = await renderHook(() => useVoiceInput({ onTranscript: jest.fn() }))

    await act(async () => {
      await result.current.start()
    })
    expect(result.current.listening).toBe(true)

    await act(() => {
      fireEvent('end', {})
    })
    expect(result.current.listening).toBe(false)
  })

  it('unmount calls ExpoSpeechRecognitionModule.stop() exactly once', async () => {
    const { unmount } = await renderHook(() => useVoiceInput({ onTranscript: jest.fn() }))
    stopModule.mockClear()
    await unmount()
    expect(stopModule).toHaveBeenCalledTimes(1)
  })

  it('silence timer: 30s with no result auto-stops; listening goes false', async () => {
    requestPermissions.mockResolvedValue({ granted: true })
    const { result } = await renderHook(() => useVoiceInput({ onTranscript: jest.fn() }))

    await act(async () => {
      await result.current.start()
    })
    expect(result.current.listening).toBe(true)
    stopModule.mockClear()

    await act(() => {
      jest.advanceTimersByTime(30_000)
    })

    expect(stopModule).toHaveBeenCalledTimes(1)
    expect(result.current.listening).toBe(false)
  })

  it('silence timer resets on each result event (29s + result + 29s → still listening)', async () => {
    requestPermissions.mockResolvedValue({ granted: true })
    const onTranscript = jest.fn()
    const { result } = await renderHook(() => useVoiceInput({ onTranscript }))

    await act(async () => {
      await result.current.start()
    })
    stopModule.mockClear()

    await act(() => {
      jest.advanceTimersByTime(29_000)
    })
    expect(result.current.listening).toBe(true)

    await act(() => {
      fireEvent('result', { results: [{ transcript: 'still here' }] })
    })

    await act(() => {
      jest.advanceTimersByTime(29_000)
    })

    expect(stopModule).not.toHaveBeenCalled()
    expect(result.current.listening).toBe(true)
  })
})

describe('useVoiceInput language and on-device policy', () => {
  const platform = { OS: Platform.OS, Version: Platform.Version }

  function setPlatform(OS: string, Version: number | string) {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => OS })
    Object.defineProperty(Platform, 'Version', { configurable: true, get: () => Version })
  }

  beforeEach(() => {
    jest.useFakeTimers()
    setPlatform('ios', '26.0')
    requestPermissions.mockResolvedValue({ granted: true })
    supportsOnDevice.mockReturnValue(true)
    useSettingsStore.setState({
      locale: 'en',
      speechLanguage: null,
      allowOnlineSpeechRecognition: false,
    })
  })

  afterEach(() => {
    jest.useRealTimers()
    setPlatform(platform.OS, platform.Version)
  })

  async function startHook(onFailure = jest.fn()) {
    const { result } = await renderHook(() => useVoiceInput({ onTranscript: jest.fn(), onFailure }))
    await act(async () => {
      await result.current.start()
    })
    return { result, onFailure }
  }

  it.each([
    ['en', 'en-US'],
    ['he', 'he-IL'],
    ['ar', 'ar-SA'],
    ['ru', 'ru-RU'],
  ] as const)('follows the %s display language', async (locale, lang) => {
    useSettingsStore.setState({ locale })
    await startHook()
    expect(startModule).toHaveBeenCalledWith(expect.objectContaining({ lang }))
  })

  it('prefers the chosen speech language over the display language', async () => {
    useSettingsStore.setState({ locale: 'he', speechLanguage: 'ru' })
    await startHook()
    expect(startModule).toHaveBeenCalledWith(expect.objectContaining({ lang: 'ru-RU' }))
  })

  it('uses a speech language changed while the composer is already mounted', async () => {
    const { result } = await renderHook(() => useVoiceInput({ onTranscript: jest.fn() }))
    await act(() => {
      useSettingsStore.getState().setSpeechLanguage('ar')
    })
    await act(async () => {
      await result.current.start()
    })
    expect(startModule).toHaveBeenCalledWith(expect.objectContaining({ lang: 'ar-SA' }))
  })

  it.each([
    ['ios', '26.0'],
    ['android', 34],
  ] as const)('requires on-device recognition by default on %s', async (os, version) => {
    setPlatform(os, version)
    await startHook()
    expect(startModule).toHaveBeenCalledWith(
      expect.objectContaining({ requiresOnDeviceRecognition: true }),
    )
  })

  it.each([
    ['ios', '26.0'],
    ['android', 31],
  ] as const)('stops requiring it once online recognition is allowed on %s', async (os, version) => {
    setPlatform(os, version)
    supportsOnDevice.mockReturnValue(false)
    useSettingsStore.setState({ allowOnlineSpeechRecognition: true })
    await startHook()
    expect(startModule).toHaveBeenCalledWith(
      expect.objectContaining({ requiresOnDeviceRecognition: false }),
    )
  })

  // Below API 33, or without an on-device recognizer, the library falls back to the
  // default service, which may send audio online.
  it('refuses to start on web, which ignores the on-device flag', async () => {
    setPlatform('web', 0)
    const { result } = await renderHook(() => useVoiceInput({ onTranscript: jest.fn() }))

    await act(async () => {
      await expect(result.current.start()).rejects.toThrow('ON_DEVICE_UNAVAILABLE')
    })

    expect(startModule).not.toHaveBeenCalled()
  })

  it.each([
    [32, true],
    [34, false],
  ])('refuses to start on Android API %i (on-device support: %s)', async (version, supported) => {
    setPlatform('android', version)
    supportsOnDevice.mockReturnValue(supported)
    const { result } = await renderHook(() => useVoiceInput({ onTranscript: jest.fn() }))

    await act(async () => {
      await expect(result.current.start()).rejects.toThrow('ON_DEVICE_UNAVAILABLE')
    })

    expect(requestPermissions).not.toHaveBeenCalled()
    expect(startModule).not.toHaveBeenCalled()
    expect(result.current.listening).toBe(false)
  })

  it.each(['language-not-supported', 'service-not-allowed', 'network'])(
    'reports a %s failure',
    async (error) => {
      const { onFailure } = await startHook()
      await act(() => {
        fireEvent('error', { error })
      })
      // Not a call count: the mock keeps one handler per render.
      expect(onFailure).toHaveBeenCalled()
    },
  )

  it.each(['no-speech', 'aborted'])('stays quiet on %s', async (error) => {
    const { onFailure } = await startHook()
    await act(() => {
      fireEvent('error', { error })
    })
    expect(onFailure).not.toHaveBeenCalled()
  })

  // Speech events are global: every mounted composer receives them.
  it('does not report a failure from a recognition this composer did not start', async () => {
    const onFailure = jest.fn()
    await renderHook(() => useVoiceInput({ onTranscript: jest.fn(), onFailure }))
    await act(() => {
      fireEvent('error', { error: 'language-not-supported' })
    })
    expect(onFailure).not.toHaveBeenCalled()
  })

  it.each(['end', 'cancel'])('stops listening for failures after %s', async (how) => {
    const { result, onFailure } = await startHook()
    await act(() => {
      if (how === 'end') fireEvent('end', {})
      else result.current.cancel()
    })
    await act(() => {
      fireEvent('error', { error: 'language-not-supported' })
    })
    expect(onFailure).not.toHaveBeenCalled()
  })
})
