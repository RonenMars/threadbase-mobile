import React, { useRef, useState } from 'react'
import {
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native'
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller'
import Animated, { FadeIn } from 'react-native-reanimated'
import { ArrowLeft, ArrowRight, Check } from 'phosphor-react-native'
import { useTranslation } from 'react-i18next'
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard'
import { useTBPair, type PairResult, type PairLogKind } from '@/hooks/useTBPair'
import { PairScannerModal } from '@/components/pair/PairScannerModal'
import { PairConfirmGate, type PendingPairTarget } from '@/components/pair/PairConfirmGate'
import { WrappedKeyWarning } from '@/components/servers/WrappedKeyWarning'
import { useWrappedKeyWarning } from '@/hooks/useWrappedKeyWarning'
import { PairCameraIdentityCard } from '@/components/pair/PairCameraIdentityCard'
import { pendingTargetFromPaste } from '@/services/pair-confirm-target'
import { formatFingerprint } from '@/services/e2ee/fingerprint'
import { ServerFormFields } from '@/components/servers/ServerFormFields'
import { classifyPairCredential, parsePairUri, type ExchangeResult } from '@/services/pair-exchange'
import { isServerUrlAlreadyAdded } from '@/stores/servers'
import { openSupportEmail } from '@/services/feedback-transport'
import { isValidHttpServerUrl } from '@/lib/serverUrl'
import { layoutDirectionStyle, textDirectionStyle as makeTextDirectionStyle } from '@/lib/rtl'
import { PrimaryButton } from '../components/PrimaryButton'
import { TerminalCard } from '../components/TerminalCard'
import { InfoTooltip } from '../components/InfoTooltip'
import { colors, fonts } from '../theme'

type Mode = 'choose' | 'manual' | 'qr-explain'

interface Props {
  onPaired: (result: PairResult) => void
  onAdvance: () => void
}

function colorForKind(k: PairLogKind): string {
  if (k === 'ok') return colors.green400
  if (k === 'i') return colors.blue400
  if (k === 'err') return colors.red400
  return colors.fg3
}

function CopyableCommand({ command }: { command: string }) {
  const { t } = useTranslation('onboarding')
  const { copied, copy } = useCopyToClipboard(2000)

  const handleCopy = () => void copy(command)

  return (
    <TouchableOpacity
      testID="copy-command-btn"
      onPress={handleCopy}
      style={copyStyles.row}
      activeOpacity={0.7}
    >
      <Text style={copyStyles.command}>$ {command}</Text>
      <View style={copyStyles.badge}>
        {copied ? (
          <Check
            testID="copy-command-copied-icon"
            size={12}
            weight="bold"
            color={colors.blue400}
          />
        ) : null}
        <Text style={copyStyles.badgeText}>
          {copied ? t('connect.copied') : t('connect.copy')}
        </Text>
      </View>
    </TouchableOpacity>
  )
}

const copyStyles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.ink3,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    marginTop: 6,
    borderWidth: 1,
    borderColor: colors.ink5,
  },
  command: {
    color: colors.fg1,
    fontFamily: fonts.mono,
    fontSize: 15.5,
    fontWeight: '700',
  },
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  badgeText: {
    color: colors.blue400,
    fontFamily: fonts.mono,
    fontSize: 13.5,
    fontWeight: '700',
    letterSpacing: 0.3,
  },
})

export function ConnectStep({ onPaired, onAdvance }: Props) {
  const { t, i18n } = useTranslation(['onboarding', 'pair'])
  const localeDirection = i18n.dir() === 'rtl' ? 'rtl' : 'ltr'
  const textDirectionStyle = localeDirection === 'rtl' ? styles.textRtl : styles.textLtr
  const [protocol, setProtocol] = useState<'http' | 'https'>('http')
  const [urlHost, setUrlHost] = useState('')
  const [token, setToken] = useState('')
  const [label, setLabel] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>('choose')
  const [scannerOpen, setScannerOpen] = useState(false)
  const [confirmTarget, setConfirmTarget] = useState<PendingPairTarget | null>(null)
  const [cameraFingerprint, setCameraFingerprint] = useState<string | null>(null)
  const pendingResult = useRef<PairResult | null>(null)
  const pendingScan = useRef<ExchangeResult | null>(null)
  const { phase, log, pair, reset } = useTBPair()
  const browserWrapsKey = useWrappedKeyWarning()

  // A pasted threadbase:// pair URI carries its own server URL.
  const credentialKind = classifyPairCredential(token)
  const valid =
    token.trim().length >= 8 &&
    (credentialKind === 'pair-uri' || urlHost.trim().length > 0)
  const busy = phase !== 'idle' && phase !== 'err'

  const handleConnect = () => {
    if (!valid || busy) return
    if (credentialKind !== 'pair-uri') {
      const fullUrl = `${protocol}://${urlHost.trim()}`
      if (!isValidHttpServerUrl(fullUrl)) {
        setUrlError(t('connect.invalidUrl'))
        return
      }
    } else {
      try {
        const parsed = parsePairUri(token)
        if (isServerUrlAlreadyAdded(parsed.url)) {
          setUrlError(t('pair:scanner.errors.alreadyAdded'))
          return
        }
      } catch {
        // parsePairUri throws on a bad URI; pair() reports that itself.
      }
    }
    setUrlError(null)
    pair({
      url: urlHost.trim() ? `${protocol}://${urlHost.trim()}` : '',
      token,
      onSuccess: (result) => {
        const merged = { ...result, label: label.trim() || result.label }
        pendingResult.current = merged
        setConfirmTarget(pendingTargetFromPaste(token, merged))
      },
    })
  }

  const commitScan = (result: ExchangeResult) => {
    onPaired({
      url: result.url,
      apiKey: result.apiKey,
      label: result.machineName ?? undefined,
      deviceId: result.deviceId ?? undefined,
      deviceToken: result.deviceToken ?? undefined,
      capabilities: result.capabilities ?? undefined,
      serverPublicKey: result.serverPublicKey ?? undefined,
      requireEncryption: result.e2eeRequired,
      publicUrl: result.publicUrl ?? undefined,
      relayUrl: result.relayUrl ?? undefined,
    })
    onAdvance()
  }

  const handleScanSuccess = (result: ExchangeResult) => {
    setScannerOpen(false)
    // Camera scan is the out-of-band channel, so this is not a confirm gate.
    // When the QR carried a fingerprint, show it so it can be glanced at next
    // to the code printed under that QR.
    if (result.serverPublicKey) {
      pendingScan.current = result
      setCameraFingerprint(formatFingerprint(result.serverPublicKey))
      return
    }
    commitScan(result)
  }

  const finishCameraIdentity = () => {
    const result = pendingScan.current
    pendingScan.current = null
    setCameraFingerprint(null)
    if (result) commitScan(result)
  }

  const rejectCameraIdentity = () => {
    pendingScan.current = null
    setCameraFingerprint(null)
  }

  const backToOptionsControl = (
    <TouchableOpacity
      testID="onboarding-connect-back-to-choose"
      onPress={() => setMode('choose')}
      style={[styles.linkBtnTop, layoutDirectionStyle(localeDirection)]}
    >
      {localeDirection === 'rtl' ? (
        <ArrowRight
          testID="onboarding-connect-back-arrow-right"
          size={16}
          weight="bold"
          color={colors.blue400}
          mirrored={false}
        />
      ) : (
        <ArrowLeft
          testID="onboarding-connect-back-arrow-left"
          size={16}
          weight="bold"
          color={colors.blue400}
          mirrored={false}
        />
      )}
      <Text style={[styles.linkText, textDirectionStyle]}>{t('connect.backToOptions')}</Text>
    </TouchableOpacity>
  )

  if (mode === 'choose') {
    return (
      <View
        testID="onboarding-connect-root"
        style={[styles.root, layoutDirectionStyle(localeDirection)]}
      >
        <Text style={[styles.eyebrow, textDirectionStyle]}>{t('connect.eyebrow')}</Text>
        <Text style={[styles.headline, textDirectionStyle]}>{t('connect.headline')}</Text>
        <Text style={[styles.modeBlurb, textDirectionStyle]}>{t('connect.modeBlurb')}</Text>
        <Text style={[styles.connectivityHint, textDirectionStyle]}>{t('connect.connectivityHint')}</Text>
        {browserWrapsKey ? <WrappedKeyWarning /> : null}

        <TouchableOpacity
          testID="onboarding-connect-qr-card"
          style={[styles.modeCard, styles.modeCardPrimary]}
          onPress={() => setMode('qr-explain')}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={t('connect.scanQr')}
        >
          <View style={[styles.modeCardHeader, layoutDirectionStyle(localeDirection)]}>
            <Text style={[styles.modeCardTitle, textDirectionStyle]}>{t('connect.scanQr')}</Text>
            <Text style={[styles.recommendedBadge, textDirectionStyle]}>{t('connect.recommended')}</Text>
          </View>
          <Text style={[styles.modeCardBody, textDirectionStyle]}>{t('connect.scanQrBody')}</Text>
        </TouchableOpacity>

        <TouchableOpacity
          testID="onboarding-connect-paste-card"
          style={styles.modeCard}
          onPress={() => setMode('manual')}
          activeOpacity={0.85}
          accessibilityRole="button"
          accessibilityLabel={t('connect.pasteCredentials')}
        >
          <Text style={[styles.modeCardTitle, textDirectionStyle]}>{t('connect.pasteCredentials')}</Text>
          <Text style={[styles.modeCardBody, textDirectionStyle]}>{t('connect.pasteCredentialsBody')}</Text>
        </TouchableOpacity>
      </View>
    )
  }

  if (mode === 'qr-explain') {
    return (
      <View
        testID="onboarding-connect-root"
        style={[styles.root, layoutDirectionStyle(localeDirection)]}
      >
        {backToOptionsControl}
        <Text style={[styles.eyebrow, textDirectionStyle]}>{t('connect.qrEyebrow')}</Text>
        <Text style={[styles.headline, textDirectionStyle]}>{t('connect.qrHeadline')}</Text>

        <TerminalCard>
          <Text style={[styles.explainStep, textDirectionStyle]}>{t('connect.step1')}</Text>
          <Text style={[styles.explainStep, textDirectionStyle, { marginTop: 10 }]}>{t('connect.step2')}</Text>
          <Text style={[styles.explainStep, textDirectionStyle, { marginTop: 10 }]}>{t('connect.step3')}</Text>
        </TerminalCard>
        {browserWrapsKey ? <WrappedKeyWarning /> : null}

        <View style={styles.flex} />

        <PrimaryButton onPress={() => setScannerOpen(true)}>{t('connect.openCamera')}</PrimaryButton>
        <TouchableOpacity onPress={() => setMode('manual')} style={styles.linkBtn}>
          <Text style={[styles.linkText, textDirectionStyle]}>{t('connect.manualEnterInstead')}</Text>
        </TouchableOpacity>
        <View style={{ height: 14 }} />

        <PairScannerModal
          visible={scannerOpen}
          onClose={() => setScannerOpen(false)}
          onSuccess={handleScanSuccess}
        />
        <PairCameraIdentityCard
          visible={cameraFingerprint !== null}
          fingerprint={cameraFingerprint}
          onDone={finishCameraIdentity}
          onReject={rejectCameraIdentity}
        />
      </View>
    )
  }

  return (
    <View style={styles.root}>
    <KeyboardAwareScrollView
      testID="onboarding-connect-root"
      style={[styles.flex, layoutDirectionStyle(localeDirection)]}
      contentContainerStyle={[styles.rootContent, layoutDirectionStyle(localeDirection)]}
      keyboardShouldPersistTaps="handled"
      bottomOffset={16}
    >
      {backToOptionsControl}
      <Text style={[styles.eyebrow, textDirectionStyle]}>{t('connect.eyebrow')}</Text>
      <Text style={[styles.headline, textDirectionStyle]}>{t('connect.headline')}</Text>

      <TouchableOpacity onPress={() => setMode('qr-explain')} style={styles.linkBtnTop}>
        <Text style={[styles.linkText, textDirectionStyle]}>{t('connect.manualScanInstead')}</Text>
      </TouchableOpacity>

      <TerminalCard>
        <Text style={[styles.sectionLabel, textDirectionStyle]}>{t('connect.manualSectionLabel')}</Text>
        <Text style={[styles.sectionHint, textDirectionStyle]}>{t('connect.manualSectionHint')}</Text>
        <CopyableCommand command="tb-streamer pair" />
        <Text style={[styles.sectionHint, textDirectionStyle, { marginTop: 6 }]}>{t('connect.manualSectionPasteHint')}</Text>
      </TerminalCard>

      <View style={styles.form}>
        <ServerFormFields
          label={label}
          onLabelChange={setLabel}
          protocol={protocol}
          onProtocolChange={setProtocol}
          urlHost={urlHost}
          onUrlHostChange={(v) => {
            setUrlError(null)
            setUrlHost(v)
          }}
          apiKey={token}
          onApiKeyChange={setToken}
          keyFieldLabel={t('connect.manualToken')}
          keyPlaceholder={t('connect.manualTokenPlaceholder')}
          urlAccessory={
            <InfoTooltip
              linkLabel={t('connect.networkingGuide')}
              linkUrl="https://github.com/RonenMars/threadbase-streamer#networking"
            >
              {t('connect.networkingTooltip')}
            </InfoTooltip>
          }
          keyAccessory={
            <InfoTooltip
              linkLabel={t('connect.pairingDocs')}
              linkUrl="https://github.com/RonenMars/threadbase-streamer#mobile-pairing"
            >
              {t('connect.pairingTooltip')}
            </InfoTooltip>
          }
          editable={!busy}
          urlInputTestID="onboarding-connect-url-input"
          keyInputTestID="onboarding-connect-token-input"
          onSubmitEditing={handleConnect}
        />

        {urlError ? (
          <Text testID="onboarding-connect-url-error" style={styles.urlError}>
            {urlError}
          </Text>
        ) : null}

        {browserWrapsKey ? <WrappedKeyWarning /> : null}

        {phase === 'err' ? (
          <TouchableOpacity
            testID="onboarding-connect-support"
            onPress={() => {
              void openSupportEmail('Threadbase Pairing Help')
            }}
            style={styles.supportLink}
            accessibilityRole="link"
          >
            <Text style={styles.linkText}>{t('connect.contactSupport')}</Text>
          </TouchableOpacity>
        ) : null}

        {log.length > 0 && (
          <View style={styles.logWrap}>
            {log.map((ln, i) => (
              <Animated.View
                key={`${i}-${ln.t}`}
                entering={FadeIn.duration(200)}
                style={styles.logRow}
              >
                <Text style={[styles.logLine, { color: colorForKind(ln.k) }]}>
                  <Text style={styles.logIndex}>
                    [{String(i + 1).padStart(2, '0')}]{' '}
                  </Text>
                  {ln.t}
                </Text>
              </Animated.View>
            ))}
            {phase === 'ok' && (
              <Animated.Text
                entering={FadeIn.duration(200)}
                style={[styles.logLine, { color: colors.green400, marginTop: 4 }]}
              >
                {t('connect.ready')}
              </Animated.Text>
            )}
          </View>
        )}
      </View>

      <View style={styles.flex} />

      <PrimaryButton
        testID="onboarding-connect-handshake-cta"
        onPress={handleConnect}
        disabled={!valid || busy}
      >
        {phase === 'idle'
          ? t('connect.connectIdle')
          : phase === 'ok'
            ? t('connect.connectOk')
            : phase === 'err'
              ? t('connect.connectErr')
              : t('connect.connectBusy')}
      </PrimaryButton>
      <View style={{ height: 14 }} />
    </KeyboardAwareScrollView>
    <PairConfirmGate
        visible={confirmTarget !== null}
        target={confirmTarget}
        onConfirm={() => {
          const result = pendingResult.current
          pendingResult.current = null
          setConfirmTarget(null)
          if (!result) return
          onPaired(result)
          onAdvance()
        }}
        onCancel={() => {
          pendingResult.current = null
          setConfirmTarget(null)
          reset()
        }}
      />
      <PairCameraIdentityCard
        visible={cameraFingerprint !== null}
        fingerprint={cameraFingerprint}
        onDone={finishCameraIdentity}
        onReject={rejectCameraIdentity}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, paddingHorizontal: 22, paddingTop: 4 },
  rootContent: { flexGrow: 1, paddingHorizontal: 22, paddingTop: 4 },
  textLtr: makeTextDirectionStyle('ltr'),
  textRtl: makeTextDirectionStyle('rtl'),
  eyebrow: {
    color: colors.amber400,
    fontFamily: fonts.mono,
    fontSize: 14,
    fontWeight: '700',
    letterSpacing: 2,
    textTransform: 'uppercase',
    marginBottom: 14,
  },
  headline: {
    color: colors.fg0,
    fontFamily: fonts.sans,
    fontSize: 29,
    lineHeight: 35,
    fontWeight: '700',
    letterSpacing: -0.55,
    marginBottom: 14,
  },
  sectionLabel: {
    color: colors.fg3,
    fontFamily: fonts.mono,
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: 4,
  },
  sectionHint: {
    color: colors.fg3,
    fontFamily: fonts.sans,
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 21,
  },
  form: {
    gap: 10,
    marginTop: 16,
  },
  logWrap: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: colors.ink5,
    gap: 2,
  },
  logRow: {},
  logLine: {
    fontFamily: fonts.mono,
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 23,
  },
  logIndex: { color: colors.fg4 },
  modeBlurb: {
    color: colors.fg3,
    fontFamily: fonts.mono,
    fontSize: 15.5,
    fontWeight: '600',
    lineHeight: 24,
    marginBottom: 10,
  },
  connectivityHint: {
    color: colors.fg4,
    fontFamily: fonts.mono,
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 23,
    marginBottom: 16,
  },
  modeCard: {
    borderWidth: 1,
    borderColor: colors.ink5,
    borderRadius: 8,
    padding: 14,
    marginBottom: 12,
  },
  modeCardPrimary: {
    borderColor: colors.blue400,
    backgroundColor: 'rgba(96, 165, 250, 0.08)',
  },
  modeCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    marginBottom: 4,
  },
  recommendedBadge: {
    color: colors.blue400,
    fontFamily: fonts.mono,
    fontSize: 13,
    fontWeight: '700',
    letterSpacing: 0.4,
    textTransform: 'uppercase',
  },
  modeCardTitle: {
    color: colors.fg0,
    fontFamily: fonts.sans,
    fontSize: 20,
    fontWeight: '700',
    flexShrink: 1,
  },
  modeCardBody: {
    color: colors.fg3,
    fontFamily: fonts.mono,
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 23,
  },
  urlError: {
    color: colors.red400,
    fontFamily: fonts.mono,
    fontSize: 15,
    fontWeight: '600',
    marginTop: 8,
  },
  supportLink: {
    alignSelf: 'flex-start',
    paddingVertical: 8,
  },
  explainStep: {
    color: colors.fg2,
    fontFamily: fonts.mono,
    fontSize: 15.5,
    fontWeight: '600',
    lineHeight: 24,
  },
  stepNum: {
    color: colors.amber400,
    fontWeight: '700',
  },
  linkBtn: {
    alignItems: 'center',
    paddingVertical: 12,
  },
  linkBtnTop: {
    alignSelf: 'flex-start',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    marginBottom: 4,
  },
  linkText: {
    color: colors.blue400,
    fontFamily: fonts.mono,
    fontSize: 15.5,
    fontWeight: '700',
  },
  flex: { flex: 1 },
})
