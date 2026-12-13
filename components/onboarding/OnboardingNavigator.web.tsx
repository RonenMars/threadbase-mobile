import React, { Fragment, useEffect, useRef, useState } from 'react'
import {
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { useTranslation } from 'react-i18next'
import { PairConfirmGate, type PendingPairTarget } from '@/components/pair/PairConfirmGate'
import { LRI, PDI, isolateLtr } from '@/components/pair/ltr-isolate'
import { ServerFormFields } from '@/components/servers/ServerFormFields'
import { WrappedKeyWarning } from '@/components/servers/WrappedKeyWarning'
import { useTBPair, type PairResult } from '@/hooks/useTBPair'
import { useWrappedKeyWarning } from '@/hooks/useWrappedKeyWarning'
import { SUPPORTED_LOCALES, getSupportedLocaleLabel, type SupportedLocale } from '@/lib/locale'
import { ONBOARDING_RESUME_KEY } from '@/lib/onboarding-resume'
import {
  layoutDirectionStyle,
  localeDirection,
  ltrContentStyle,
  useAppDirection,
  useTextDirectionStyle,
} from '@/lib/rtl'
import { isValidHttpServerUrl } from '@/lib/serverUrl'
import { WEB_MAX_CONTENT_WIDTH } from '@/lib/webModal'
import { hostOf, isCleartextAllowed } from '@/services/cleartext-policy'
import { pendingTargetFromPaste } from '@/services/pair-confirm-target'
import { PairExchangeError, classifyPairCredential, parsePairUri } from '@/services/pair-exchange'
import { resolvePairFailureMessage } from '@/services/pair-failure-message'
import { isServerUrlAlreadyAdded, useServersStore } from '@/stores/servers'
import { useSettingsStore } from '@/stores/settings'
import { colors, fonts } from './theme'

// The window caps this page at 768px, so the two columns have to fit inside that.
const TWO_COLUMN_MIN_WIDTH = 720
const SETUP_GUIDE_URL =
  'https://github.com/RonenMars/threadbase-streamer/blob/main/docs/guides/web-app-access.md'
const PAIR_COMMAND = 'tb-streamer pair'

interface Props {
  onDone: () => void
  mode?: 'review'
}

function betasUrl(locale: SupportedLocale): string {
  const prefix = locale === 'en' ? '' : `/${locale}`
  return `https://threadbase.sh${prefix}/betas`
}

/** The message for a link this page already knows it can't call, or null while it looks fine. */
function refusedLinkAddress(credential: string): PairExchangeError | null {
  if (classifyPairCredential(credential) !== 'pair-uri') return null
  try {
    const { url } = parsePairUri(credential)
    return isCleartextAllowed(url) ? null : new PairExchangeError('cleartext', '', hostOf(url))
  } catch {
    return null
  }
}

/**
 * Shows the isolated (LTR) parts of a sentence as commands. The isolate marks
 * stay outside the selectable text, so a copied line can be pasted into a
 * terminal or a YAML file without invisible characters.
 */
function withCommands(text: string): React.ReactNode {
  return text.split(new RegExp(`${LRI}([^${PDI}]*)${PDI}`)).map((part, i) =>
    i % 2 === 0 ? (
      part
    ) : (
      <Fragment key={i}>
        {LRI}
        <Text style={styles.code}>{part}</Text>
        {PDI}
      </Fragment>
    ),
  )
}

interface ActionProps {
  label: string
  onPress: () => void
  testID: string
  variant: 'primary' | 'secondary' | 'text'
  role?: 'button' | 'link'
  disabled?: boolean
}

function Action({ label, onPress, testID, variant, role = 'button', disabled }: ActionProps) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole={role}
      onPress={onPress}
      disabled={disabled}
      style={[styles.action, styles[variant], disabled && styles.disabled]}
    >
      <Text style={[styles.actionLabel, styles[`${variant}Label`]]}>{label}</Text>
    </Pressable>
  )
}

/** The web app's first screen: one question, then a connect step. */
export function OnboardingNavigator({ onDone, mode }: Props) {
  const { t } = useTranslation('onboarding')
  const { t: tCommon } = useTranslation('common')
  const { direction } = useAppDirection()
  const textDirection = useTextDirectionStyle()
  const locale = useSettingsStore((s) => s.locale)
  const [step, setStep] = useState<'ask' | 'connect'>('ask')
  const shownStep = useRef(step)
  const titleRef = useRef<React.ComponentRef<typeof View>>(null)

  // An old resume value would send a visitor who has connected back here.
  useEffect(() => {
    AsyncStorage.removeItem(ONBOARDING_RESUME_KEY).catch(() => undefined)
  }, [])

  useEffect(() => {
    if (shownStep.current === step) return
    shownStep.current = step
    titleRef.current?.focus()
  }, [step])

  const title = step === 'ask' ? t('web.ask.title') : t('web.connect.title')

  return (
    <ScrollView
      testID="onboarding-web"
      style={styles.root}
      contentContainerStyle={[styles.page, layoutDirectionStyle(direction)]}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.header}>
        <Text style={[styles.eyebrow, textDirection]}>{t('web.eyebrow')}</Text>
        <LanguageMenu />
      </View>

      <View style={step === 'ask' ? styles.question : styles.connect}>
        <View ref={titleRef} tabIndex={-1} accessibilityRole="header" testID={`onboarding-web-title-${step}`}>
          <Text style={[styles.title, textDirection]}>{title}</Text>
        </View>

        {step === 'ask' ? (
          <>
            <Text style={[styles.body, textDirection]}>{t('web.ask.body')}</Text>
            <View style={styles.actions}>
              <Action
                testID="onboarding-web-yes"
                variant="primary"
                label={t('web.ask.yes')}
                onPress={() => setStep('connect')}
              />
              <Action
                testID="onboarding-web-not-yet"
                variant="secondary"
                role="link"
                label={t('web.ask.notYet')}
                onPress={() => void Linking.openURL(betasUrl(locale))}
              />
              {mode === 'review' ? (
                <Action
                  testID="onboarding-web-close"
                  variant="text"
                  label={tCommon('button.close')}
                  onPress={onDone}
                />
              ) : null}
            </View>
            <Text style={[styles.footnote, textDirection]}>{t('web.ask.footer')}</Text>
          </>
        ) : (
          <ConnectForm
            onBack={() => setStep('ask')}
            onSaved={() => {
              // Outside review the auth gate leaves this screen once a server exists.
              if (mode === 'review') onDone()
            }}
          />
        )}
      </View>
    </ScrollView>
  )
}

function LanguageMenu() {
  const { t, i18n } = useTranslation('onboarding')
  const { t: tSettings } = useTranslation('settings')
  const locale = useSettingsStore((s) => s.locale)
  const setLocale = useSettingsStore((s) => s.setLocale)

  const select = (next: SupportedLocale) => {
    setLocale(next)
    void i18n.changeLanguage(next)
  }

  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={t('language.headline')}
      style={styles.languages}
    >
      {SUPPORTED_LOCALES.map(({ code }) => {
        const selected = code === locale
        return (
          <Pressable
            key={code}
            testID={`onboarding-language-option-${code}`}
            accessibilityRole="radio"
            aria-checked={selected}
            onPress={() => select(code)}
            // React Native Web presses a radio on Enter but not on Space.
            onKeyDown={(event) => {
              if (event.nativeEvent.key !== ' ') return
              event.preventDefault()
              select(code)
            }}
            style={[styles.language, selected && styles.languageSelected]}
          >
            <Text
              style={[
                styles.languageLabel,
                selected && styles.languageLabelSelected,
                layoutDirectionStyle(localeDirection(code)),
              ]}
            >
              {getSupportedLocaleLabel(code, tSettings)}
            </Text>
          </Pressable>
        )
      })}
    </View>
  )
}

function Requirement({ lead, body }: { lead: string; body: string }) {
  const textDirection = useTextDirectionStyle()
  return (
    <Text style={[styles.body, textDirection]}>
      <Text style={styles.lead}>{withCommands(lead)}</Text> {withCommands(body)}
    </Text>
  )
}

function ConnectForm({ onBack, onSaved }: { onBack: () => void; onSaved: () => void }) {
  const { t } = useTranslation('onboarding')
  const { t: tPair } = useTranslation('pair')
  const textDirection = useTextDirectionStyle()
  const twoColumns = useWindowDimensions().width >= TWO_COLUMN_MIN_WIDTH
  const addServer = useServersStore((s) => s.addServer)
  const browserWrapsKey = useWrappedKeyWarning()
  const { phase, error, pair, reset } = useTBPair()

  const [manual, setManual] = useState(false)
  const [link, setLink] = useState('')
  const [protocol, setProtocol] = useState<'http' | 'https'>('https')
  const [urlHost, setUrlHost] = useState('')
  const [token, setToken] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [confirmTarget, setConfirmTarget] = useState<PendingPairTarget | null>(null)
  const pendingResult = useRef<PairResult | null>(null)

  const credential = (manual ? token : link).trim()
  const isLink = !manual || classifyPairCredential(credential) === 'pair-uri'
  const refused = refusedLinkAddress(credential)
  const refusedMessage = refused ? resolvePairFailureMessage(refused, tPair) : null
  const busy = phase !== 'idle' && phase !== 'err'
  const ready = !refused && credential.length >= 8 && (isLink || urlHost.trim().length > 0)
  const message = refusedMessage ?? formError ?? error
  const connectLabel = busy ? t('connect.connectBusy') : t('connect.connectIdle')
  const swapLabel = manual ? t('web.connect.useLink') : t('web.connect.useAddress')

  const edit = (change: () => void) => {
    setFormError(null)
    if (phase === 'err') reset()
    change()
  }

  const handleConnect = () => {
    if (!ready) return
    let url: string
    try {
      url = isLink ? parsePairUri(credential).url : `${protocol}://${urlHost.trim()}`
    } catch (err) {
      setFormError(
        resolvePairFailureMessage(err instanceof Error ? err : new Error(String(err)), tPair),
      )
      return
    }
    if (!isValidHttpServerUrl(url)) {
      setFormError(t('connect.invalidUrl'))
      return
    }
    if (isServerUrlAlreadyAdded(url)) {
      setFormError(tPair('scanner.errors.alreadyAdded'))
      return
    }
    setFormError(null)
    pair({
      url,
      token: credential,
      onSuccess: (result) => {
        pendingResult.current = result
        setConfirmTarget(pendingTargetFromPaste(credential, result))
      },
    })
  }

  const handleConfirm = async () => {
    const result = pendingResult.current
    if (!result) return
    pendingResult.current = null
    setConfirmTarget(null)
    try {
      const saved = await addServer(result.url, result.apiKey, result.label, {
        deviceId: result.deviceId,
        deviceToken: result.deviceToken,
        capabilities: result.capabilities,
        publicUrl: result.publicUrl,
        relayUrl: result.relayUrl,
        serverPublicKey: result.serverPublicKey,
        requireEncryption: result.requireEncryption,
      })
      if (typeof saved === 'string') {
        onSaved()
        return
      }
      setFormError(tPair('scanner.errors.alreadyAdded'))
    } catch {
      setFormError(tPair('scanner.errors.generic'))
    }
    reset()
  }

  const handleCancel = () => {
    pendingResult.current = null
    setConfirmTarget(null)
    reset()
  }

  return (
    <>
      <View style={[styles.columns, twoColumns && styles.columnsWide]}>
        <View style={[styles.column, twoColumns && styles.columnWide]}>
          <Text style={[styles.body, textDirection]}>{t('web.connect.intro')}</Text>
          <Requirement
            lead={t('web.connect.addressLead', { scheme: isolateLtr('https://') })}
            body={t('web.connect.addressBody')}
          />
          <Requirement
            lead={t('web.connect.publicUrlLead', { setting: isolateLtr('public_url') })}
            body={t('web.connect.publicUrlBody', { file: isolateLtr('~/.threadbase/server.yaml') })}
          />
          <Requirement
            lead={t('web.connect.allowLead')}
            body={t('web.connect.allowBody', {
              line: isolateLtr(`browser_cors: ${window.location.origin}`),
            })}
          />
          <Text style={[styles.body, textDirection]}>
            {withCommands(
              t('web.connect.restart', { command: isolateLtr('tb-streamer service restart') }),
            )}
          </Text>
        </View>

        <View style={[styles.column, twoColumns && styles.columnWide]}>
          {manual ? (
            <ServerFormFields
              protocol={protocol}
              onProtocolChange={(next) => edit(() => setProtocol(next))}
              urlHost={urlHost}
              onUrlHostChange={(next) => edit(() => setUrlHost(next))}
              apiKey={token}
              onApiKeyChange={(next) => edit(() => setToken(next))}
              keyFieldLabel={t('connect.manualToken')}
              keyPlaceholder={t('connect.manualTokenPlaceholder')}
              editable={!busy}
              urlInputTestID="onboarding-connect-url-input"
              keyInputTestID="onboarding-connect-token-input"
              onSubmitEditing={handleConnect}
            />
          ) : (
            <>
              <Text style={[styles.lead, textDirection]}>
                {withCommands(t('web.connect.linkLabel', { command: isolateLtr(PAIR_COMMAND) }))}
              </Text>
              <TextInput
                testID="onboarding-connect-link-input"
                accessibilityLabel={t('web.connect.linkLabel', { command: PAIR_COMMAND })}
                value={link}
                onChangeText={(next) => edit(() => setLink(next))}
                onSubmitEditing={handleConnect}
                editable={!busy}
                autoCapitalize="none"
                autoComplete="off"
                autoCorrect={false}
                spellCheck={false}
                style={[styles.input, ltrContentStyle]}
              />
              <Text style={[styles.footnote, textDirection]}>{t('web.connect.linkHint')}</Text>
            </>
          )}

          {browserWrapsKey ? <WrappedKeyWarning /> : null}

          {message ? (
            <Text
              testID="onboarding-connect-error"
              accessibilityRole="alert"
              style={[styles.error, textDirection]}
            >
              {withCommands(message)}
            </Text>
          ) : null}

          <Action
            testID="onboarding-connect-handshake-cta"
            variant="primary"
            label={connectLabel}
            onPress={handleConnect}
            disabled={!ready || busy}
          />
          <Action
            testID="onboarding-web-swap"
            variant="text"
            label={swapLabel}
            onPress={() => edit(() => setManual(!manual))}
            disabled={busy}
          />
          <Action
            testID="onboarding-web-setup-guide"
            variant="text"
            role="link"
            label={t('web.connect.setupGuide')}
            onPress={() => void Linking.openURL(SETUP_GUIDE_URL)}
          />
          <Action
            testID="onboarding-web-back"
            variant="text"
            label={t('shell.back')}
            onPress={onBack}
            disabled={busy}
          />
        </View>
      </View>

      <PairConfirmGate
        visible={confirmTarget !== null}
        target={confirmTarget}
        onConfirm={() => void handleConfirm()}
        onCancel={handleCancel}
      />
    </>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.ink1 },
  page: {
    flexGrow: 1,
    width: '100%',
    maxWidth: WEB_MAX_CONTENT_WIDTH,
    alignSelf: 'center',
    paddingHorizontal: 24,
    paddingVertical: 24,
    gap: 40,
  },
  header: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  eyebrow: {
    color: colors.blue400,
    fontFamily: fonts.mono,
    fontSize: 12,
    fontWeight: '500',
  },
  languages: { flexDirection: 'row', flexWrap: 'wrap', gap: 4 },
  language: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  languageSelected: { borderColor: colors.blue500, backgroundColor: colors.ink3 },
  languageLabel: { color: colors.fg2, fontFamily: fonts.sans, fontSize: 14 },
  languageLabelSelected: { color: colors.fg0 },
  question: { width: '100%', maxWidth: 480, alignSelf: 'center', gap: 20 },
  connect: { width: '100%', gap: 24 },
  title: {
    color: colors.fg0,
    fontFamily: fonts.sans,
    fontSize: 30,
    fontWeight: '600',
    lineHeight: 36,
  },
  body: { color: colors.fg1, fontFamily: fonts.sans, fontSize: 15, lineHeight: 23 },
  lead: {
    color: colors.fg0,
    fontFamily: fonts.sans,
    fontSize: 15,
    fontWeight: '600',
    lineHeight: 23,
  },
  code: { fontFamily: fonts.mono, fontSize: 13, color: colors.fg0, userSelect: 'all' },
  footnote: { color: colors.fg2, fontFamily: fonts.sans, fontSize: 13, lineHeight: 19 },
  error: { color: colors.red400, fontFamily: fonts.sans, fontSize: 14, lineHeight: 21 },
  actions: { gap: 10, marginTop: 8 },
  action: {
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  primary: { minHeight: 50, backgroundColor: colors.blue500 },
  secondary: { minHeight: 50, borderWidth: 1, borderColor: colors.ink6, backgroundColor: colors.ink2 },
  text: {},
  disabled: { opacity: 0.5 },
  actionLabel: {
    fontFamily: fonts.sans,
    fontSize: 15,
    fontWeight: '600',
    textAlign: 'center',
  },
  primaryLabel: { color: colors.ink0 },
  secondaryLabel: { color: colors.fg0 },
  textLabel: { color: colors.blue400, fontWeight: '500' },
  columns: { gap: 28 },
  columnsWide: { flexDirection: 'row', gap: 32 },
  column: { gap: 14 },
  columnWide: { flex: 1, minWidth: 0 },
  input: {
    minHeight: 48,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.ink6,
    backgroundColor: colors.ink2,
    color: colors.fg0,
    fontFamily: fonts.mono,
    fontSize: 14,
    paddingHorizontal: 14,
  },
})
