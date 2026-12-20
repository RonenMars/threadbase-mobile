import React, { useCallback, useEffect, useId, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Linking,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native'
import { CameraView } from 'expo-camera'
import '@/services/qr-decoder'
import { useTranslation } from 'react-i18next'
import { type Theme, font, radius, spacing } from '@/constants/theme'
import { useLiveCameraPermissions } from '@/hooks/useLiveCameraPermissions'
import {
  exchangeToken,
  isRetryablePairFailure,
  parsePairUri,
  PairExchangeError,
  type ExchangeResult,
} from '@/services/pair-exchange'
import { resolvePairFailureMessage } from '@/services/pair-failure-message'
import { defaultPairDeviceName } from '@/services/pair-device-name'
import { openSupportEmail } from '@/services/feedback-transport'
import { isServerUrlAlreadyAdded } from '@/stores/servers'
import { useThemedStyles } from '@/hooks/useThemedStyles'
import { DialogScope } from '@/components/dialogs/DialogScope'
import { useDialog } from '@/hooks/useDialog'
import type { RtlStyleKit } from '@/lib/rtl'

interface Props {
  visible: boolean
  onClose: () => void
  onSuccess: (result: ExchangeResult) => void
  onDismiss?: () => void
}

type Phase = 'permission' | 'scanning' | 'exchanging' | 'error'

export function PairScannerModal({ visible, onClose, onSuccess, onDismiss }: Props) {
  const { t } = useTranslation('pair')
  const scope = useId()
  const dialog = useDialog(undefined, scope)
  const { styles, theme } = useThemedStyles(makeStyles)
  const [permission, requestPermission] = useLiveCameraPermissions()
  const [phase, setPhase] = useState<Phase>('scanning')
  const [error, setError] = useState<string | null>(null)
  const [alreadyAdded, setAlreadyAdded] = useState(false)
  const [canRetry, setCanRetry] = useState(true)
  const [scanEnabled, setScanEnabled] = useState(true)
  const handledRef = useRef(false)

  const reset = useCallback(() => {
    handledRef.current = false
    setScanEnabled(true)
    setPhase('scanning')
    setError(null)
    setAlreadyAdded(false)
    setCanRetry(true)
  }, [])

  const handleClose = useCallback(() => {
    reset()
    onClose()
  }, [onClose, reset])

  useEffect(() => {
    if (visible) queueMicrotask(reset)
  }, [visible, reset])

  const handleScanned = useCallback(
    async ({ data }: { data: string }) => {
      if (!scanEnabled || handledRef.current) return
      handledRef.current = true
      setScanEnabled(false)
      setPhase('exchanging')
      try {
        const parsed = parsePairUri(data)
        if (isServerUrlAlreadyAdded(parsed.url)) {
          setAlreadyAdded(true)
          setError(t('scanner.errors.alreadyAdded'))
          setCanRetry(false)
          setPhase('error')
          return
        }
        const result = await exchangeToken({
          url: parsed.url,
          token: parsed.token,
          deviceName: defaultPairDeviceName(),
          serverPublicKey: parsed.spk,
          relayUrl: parsed.relay,
        })
        reset()
        onSuccess(result)
        onClose()
      } catch (err) {
        const failure = err instanceof Error ? err : new Error('Pairing failed')
        setAlreadyAdded(false)
        setError(resolvePairFailureMessage(failure, t))
        setCanRetry(!(failure instanceof PairExchangeError) || isRetryablePairFailure(failure))
        setPhase('error')
      }
    },
    [onClose, onSuccess, reset, scanEnabled, t],
  )

  const showCamera =
    phase === 'scanning' && permission?.granted && visible && scanEnabled

  // Decide which screen state to show.
  let body: React.ReactNode
  if (!permission) {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={theme.text.primary} />
      </View>
    )
  } else if (!permission.granted) {
    body = (
      <View style={styles.permissionWrap}>
        <Text style={styles.permissionTitle}>{t('scanner.permissionTitle')}</Text>
        <Text style={styles.permissionBody}>{t('scanner.permissionBody')}</Text>
        {permission.canAskAgain ? (
          <TouchableOpacity
            testID="pair-scanner-allow-camera"
            style={styles.primaryBtn}
            onPress={async () => {
              const next = await requestPermission()
              if (next.granted) reset()
            }}
          >
            <Text style={styles.primaryBtnText}>{t('scanner.allowCamera')}</Text>
          </TouchableOpacity>
        ) : (
          <>
            <Text style={styles.permissionHint}>{t('scanner.permissionHint')}</Text>
            <TouchableOpacity
              testID="pair-scanner-open-settings"
              style={styles.primaryBtn}
              onPress={() => {
                void Linking.openSettings()
              }}
            >
              <Text style={styles.primaryBtnText}>{t('scanner.openSettings')}</Text>
            </TouchableOpacity>
          </>
        )}
      </View>
    )
  } else if (phase === 'exchanging') {
    body = (
      <View style={styles.center}>
        <ActivityIndicator color={theme.text.primary} />
        <Text style={styles.statusText}>{t('scanner.exchanging')}</Text>
      </View>
    )
  } else if (phase === 'error') {
    const errorHeading = alreadyAdded ? t('scanner.alreadyAddedTitle') : t('scanner.errorTitle')
    body = (
      <View style={styles.center}>
        <Text style={styles.errorTitle}>{errorHeading}</Text>
        <Text
          style={styles.errorBody}
          testID={alreadyAdded ? 'pair-scanner-already-added' : undefined}
        >
          {error}
        </Text>
        {canRetry && (
          <TouchableOpacity testID="pair-scanner-try-again" style={styles.primaryBtn} onPress={reset}>
            <Text style={styles.primaryBtnText}>{t('scanner.tryAgain')}</Text>
          </TouchableOpacity>
        )}
        {alreadyAdded ? null : (
          <TouchableOpacity
            testID="pair-scanner-support"
            onPress={() => {
              void openSupportEmail('Threadbase Pairing Help', dialog)
            }}
          >
            <Text style={styles.supportLink}>{t('scanner.contactSupport')}</Text>
          </TouchableOpacity>
        )}
      </View>
    )
  } else {
    body = (
      <>
        {showCamera && (
          <CameraView
            style={StyleSheet.absoluteFill}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
            onBarcodeScanned={handleScanned}
          />
        )}
        <View style={styles.reticleWrap} pointerEvents="none">
          <View style={styles.reticle} />
          <Text style={styles.reticleHint}>{t('scanner.reticleHint')}</Text>
        </View>
      </>
    )
  }

  return (
    <DialogScope
      scope={scope}
      visible={visible}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={handleClose}
      onDismiss={onDismiss}
    >
      <View style={styles.root} testID="pair-scanner-modal">
        {body}
        <TouchableOpacity
          testID="pair-scanner-close-btn"
          style={styles.closeBtn}
          onPress={handleClose}
          accessibilityLabel={t('scanner.close')}
        >
          <Text style={styles.closeText}>×</Text>
        </TouchableOpacity>
      </View>
    </DialogScope>
  )
}

function makeStyles(theme: Theme, rtl: RtlStyleKit) {
  return StyleSheet.create({
    // Camera screen always uses black background — camera overlay context
    root: { flex: 1, backgroundColor: '#000', ...rtl.overlay },
    closeBtn: {
      position: 'absolute',
      top: 56,
      end: 20,
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: 'rgba(0,0,0,0.55)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeText: { color: '#fff', fontSize: 28, lineHeight: 30 },
    center: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.xl,
      gap: spacing.md,
    },
    statusText: { color: theme.text.primary, fontSize: font.base },
    permissionWrap: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: spacing.xl,
      gap: spacing.md,
    },
    permissionTitle: { color: theme.text.primary, fontSize: font.xl, fontWeight: '700', ...rtl.copy },
    permissionBody: {
      color: theme.text.secondary,
      fontSize: font.base,
      lineHeight: 22,
      ...rtl.copy,
    },
    permissionHint: { color: theme.text.warning, fontSize: font.sm, textAlign: 'center' },
    primaryBtn: {
      marginTop: spacing.md,
      backgroundColor: theme.text.accent,
      borderRadius: radius.md,
      paddingVertical: spacing.md,
      paddingHorizontal: spacing.xl,
    },
    primaryBtnText: { color: theme.text.onAccent, fontSize: font.base, fontWeight: '700', ...rtl.copy },
    reticleWrap: {
      position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
      alignItems: 'center',
      justifyContent: 'center',
      gap: spacing.lg,
    },
    reticle: {
      width: 240,
      height: 240,
      borderWidth: 2,
      borderColor: '#fff',
      borderRadius: radius.lg,
      backgroundColor: 'transparent',
    },
    reticleHint: {
      color: '#fff',
      fontSize: font.base,
      textShadowColor: 'rgba(0,0,0,0.7)',
      textShadowRadius: 6,
    },
    errorTitle: { color: theme.text.danger, fontSize: font.lg, fontWeight: '700' },
    errorBody: {
      color: theme.text.primary,
      fontSize: font.base,
      textAlign: 'center',
      lineHeight: 22,
    },
    supportLink: {
      color: theme.text.accent,
      fontSize: font.sm,
      fontWeight: '600',
      marginTop: spacing.sm,
    },
  })
}
