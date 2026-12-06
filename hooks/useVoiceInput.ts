import { useCallback, useEffect, useRef, useState } from 'react'
import { Platform } from 'react-native'
import * as Device from 'expo-device'
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition'
import { SPEECH_RECOGNITION_TAGS } from '@/lib/locale'
import { useSettingsStore } from '@/stores/settings'

type UseVoiceInputArgs = {
  onTranscript: (text: string) => void
  contextualStrings?: string[]
  /** Recognition failed for a reason the user can act on: language, service or network. */
  onFailure?: () => void
}

const SILENCE_TIMEOUT_MS = 30_000
const ACTIONABLE_ERRORS = ['language-not-supported', 'service-not-allowed', 'network']

// On Android only API 33+ can be told to use the on-device recognizer; anything else
// gets the default service, which may send audio online. Web ignores the flag.
function canRecognizeOnDevice() {
  // iOS can only answer per language, natively: see patches/expo-speech-recognition.
  if (Platform.OS === 'ios') return true
  return (
    Platform.OS === 'android' &&
    Number(Platform.Version) >= 33 &&
    ExpoSpeechRecognitionModule.supportsOnDeviceRecognition()
  )
}

export function useVoiceInput({ onTranscript, contextualStrings, onFailure }: UseVoiceInputArgs) {
  const [listening, setListening] = useState(false)
  const silenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // False after cancel(): a result already in flight must not refill a composer
  // that was just sent and cleared.
  const acceptResultsRef = useRef(false)
  // Speech events reach every mounted composer; this marks the one that started.
  const ownsRecognitionRef = useRef(false)

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimer.current) {
      clearTimeout(silenceTimer.current)
      silenceTimer.current = null
    }
  }, [])

  const armSilenceTimer = useCallback(() => {
    clearSilenceTimer()
    silenceTimer.current = setTimeout(() => {
      try {
        ExpoSpeechRecognitionModule.stop()
      } catch {}
      setListening(false)
    }, SILENCE_TIMEOUT_MS)
  }, [clearSilenceTimer])

  useSpeechRecognitionEvent('result', (e: { results: { transcript: string }[] }) => {
    if (!acceptResultsRef.current) return
    armSilenceTimer()
    const transcript = e.results[0]?.transcript ?? ''
    if (transcript) onTranscript(transcript)
  })

  useSpeechRecognitionEvent('end', () => {
    ownsRecognitionRef.current = false
    clearSilenceTimer()
    setListening(false)
  })

  useSpeechRecognitionEvent('error', (e: { error: string }) => {
    clearSilenceTimer()
    setListening(false)
    if (ownsRecognitionRef.current && ACTIONABLE_ERRORS.includes(e.error)) onFailure?.()
  })

  useEffect(
    () => () => {
      clearSilenceTimer()
      try {
        ExpoSpeechRecognitionModule.stop()
      } catch {}
    },
    [clearSilenceTimer],
  )

  const start = useCallback(async () => {
    // Simulators have no real mic; AVAudioEngine input init RPC-times-out and
    // aborts the process (native SIGABRT, uncatchable from JS). Skip there.
    if (!Device.isDevice) {
      throw new Error('VOICE_UNAVAILABLE')
    }
    // Read at start, so a Settings change applies to every session at once.
    const { locale, speechLanguage, allowOnlineSpeechRecognition } = useSettingsStore.getState()
    if (!allowOnlineSpeechRecognition && !canRecognizeOnDevice()) {
      throw new Error('ON_DEVICE_UNAVAILABLE')
    }
    const { granted } = await ExpoSpeechRecognitionModule.requestPermissionsAsync()
    if (!granted) {
      throw new Error('PERMISSION_DENIED')
    }
    acceptResultsRef.current = true
    ownsRecognitionRef.current = true
    setListening(true)
    armSilenceTimer()
    ExpoSpeechRecognitionModule.start({
      lang: SPEECH_RECOGNITION_TAGS[speechLanguage ?? locale],
      interimResults: true,
      continuous: true,
      requiresOnDeviceRecognition: !allowOnlineSpeechRecognition,
      contextualStrings,
    })
  }, [contextualStrings, armSilenceTimer])

  const stop = useCallback(() => {
    clearSilenceTimer()
    try {
      ExpoSpeechRecognitionModule.stop()
    } catch {}
    setListening(false)
  }, [clearSilenceTimer])

  // stop() asks the recognizer for a final `result`; abort() discards it.
  const cancel = useCallback(() => {
    acceptResultsRef.current = false
    ownsRecognitionRef.current = false
    clearSilenceTimer()
    try {
      ExpoSpeechRecognitionModule.abort()
    } catch {}
    setListening(false)
  }, [clearSilenceTimer])

  return { listening, start, stop, cancel }
}
