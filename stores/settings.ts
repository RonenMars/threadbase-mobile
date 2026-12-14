import { create } from 'zustand'
import AsyncStorage from '@react-native-async-storage/async-storage'
import type { NotificationPreferences } from '@/types/api'
import {
  migrateNotificationPrefs,
  type StoredNotificationPreferences,
} from '@/lib/notification-prefs'
import type { SessionsLayout } from '@/types/ui'
import type { BoardColumnId } from '@/lib/boardColumns'
import { THEMES } from '@/constants/theme'
import type { ThemeId } from '@/constants/theme'
import {
  coerceSessionLeaveAction,
  DEFAULT_SESSION_LEAVE_ACTION,
  type SessionLeaveAction,
} from '@/lib/sessionLeavePolicy'
import { SIDEBAR_DEFAULT_WIDTH, clampSidebarWidth } from '@/lib/sidebarWidth'
import { getLocales } from 'expo-localization'
import { resolveSupportedLocale, SUPPORTED_LOCALES, type SupportedLocale } from '@/lib/locale'

const VALID_THEME_IDS = new Set<string>([...Object.keys(THEMES), 'system'])

function isValidThemeId(v: unknown): v is ThemeId {
  return typeof v === 'string' && VALID_THEME_IDS.has(v)
}

// Retired palettes, each mapped to the closest one that is kept.
const LEGACY_THEME_IDS = {
  appleGlass: 'dark',
  dracula: 'dark',
  githubDark: 'dark',
  githubLight: 'light',
  oneLight: 'light',
  solarizedDark: 'dark',
  solarizedLight: 'light',
  rosePine: 'catppuccin',
  tokyoNight: 'catppuccin',
} as const satisfies Record<string, ThemeId>

type LegacyThemeId = keyof typeof LEGACY_THEME_IDS

function isLegacyThemeId(v: unknown): v is LegacyThemeId {
  return typeof v === 'string' && v in LEGACY_THEME_IDS
}

export type AddServerAction = 'ask' | 'add' | 'replace' | 'keep'
export type { SessionLeaveAction }

const ASYNC_KEY_SETTINGS = 'threadbase_settings'
const DEFAULT_LOCALE = resolveSupportedLocale(getLocales())

/** How chat message text is laid out: the app language's direction, a fixed one, or each line's own. */
export type MessageDirection = 'app' | 'ltr' | 'rtl' | 'auto'
export type RowPreviewMode = 'first' | 'last' | 'auto' | 'off'
export type RowPathDisplay = 'smart' | 'full' | 'last-segment'
export type RowServerIndicator = 'auto' | 'always' | 'never'
export type RowServerChipVariant = 'label' | 'letter' | 'symbol'
export type RowPreviewModalCount = 5 | 10 | 20

interface SettingsStore {
  colorScheme: ThemeId
  completedSessionFadeMs: number
  terminalMaxLines: number
  notifications: NotificationPreferences
  historyMessageDisplay: 'first' | 'last'
  addServerAction: AddServerAction
  sessionLeaveAction: SessionLeaveAction
  /** "Skip this warning in the future" on the Keep running notice. */
  skipLeaveNotice: boolean
  sessionsLayout: SessionsLayout
  /** Renders Projects as the flat multi-server tree instead of the project
   *  card list. Toggled from the Filter & Sort drawer. */
  sessionsTreeView: boolean
  boardOpen: boolean
  sidebarCollapsed: boolean
  sidebarWidth: number
  boardColumn: BoardColumnId | null
  /**
   * Renders agent markdown in the terminal transcript instead of its source.
   * On by default; off is the debugging view, where seeing exactly what the
   * agent emitted matters more than reading it comfortably.
   */
  terminalRenderMarkdown: boolean
  /** Browse yellow note for `version_unverified`. Default off. */
  showProviderVersionWarning: boolean
  /** Open a session the streamer marks `multiAgent` as a conversation. Default off. */
  multiAgentSessions: boolean
  locale: SupportedLocale
  biometricLock: boolean
  /** Standing Anonymous Diagnostics consent (Sentry). Default OFF. See
   * services/sentry.ts and docs/specs/anonymous-diagnostics-consent-v0.1.md. */
  anonymousDiagnosticsEnabled: boolean
  /** Whether the post-upgrade crash-reporting notice has been dismissed. */
  crashReportingNoticeDismissed: boolean
  /** Which diagnostics terms the user answered (`currentDiagnosticsTermsKey()` in
   * services/sentry.ts). `null` until they answer the launch notice. */
  diagnosticsTermsAccepted: string | null
  /** True once `hydrate()` has finished, so launch UI can tell "not answered" from
   * "not loaded yet". Not persisted. */
  hydrated: boolean
  /** This installation's onboarding Anonymous Diagnostics experiment arm
   * (spec §7): 40% treatment / 60% control. Assigned once on first hydrate,
   * persisted, and never reassigned. `null` until assigned. */
  onboardingDiagnosticsExperimentVariant: 'treatment' | 'control' | null
  /** Epoch-ms timestamps of each time the post-feedback Anonymous Diagnostics
   * suggestion was shown (spec §14: max 2 per rolling 30-day window). */
  postFeedbackDiagnosticsSuggestionImpressions: number[]
  // Conversation row settings (Conversation list redesign §13).
  rowPreviewMode: RowPreviewMode
  rowPathDisplay: RowPathDisplay
  rowServerIndicator: RowServerIndicator
  rowServerChipVariant: RowServerChipVariant
  rowPreviewModalCount: RowPreviewModalCount
  setColorScheme: (scheme: ThemeId) => void
  setCompletedSessionFadeMs: (ms: number) => void
  setTerminalMaxLines: (n: number) => void
  setNotifications: (prefs: Partial<NotificationPreferences>) => void
  setHistoryMessageDisplay: (v: 'first' | 'last') => void
  setAddServerAction: (v: AddServerAction) => void
  setSessionLeaveAction: (v: SessionLeaveAction) => void
  setSkipLeaveNotice: (v: boolean) => void
  setSessionsLayout: (v: SessionsLayout) => void
  setSessionsTreeView: (v: boolean) => void
  setBoardOpen: (v: boolean) => void
  setSidebarCollapsed: (v: boolean) => void
  setSidebarWidth: (v: number) => void
  setBoardColumn: (v: BoardColumnId) => void
  setTerminalRenderMarkdown: (v: boolean) => void
  setShowProviderVersionWarning: (v: boolean) => void
  setMultiAgentSessions: (v: boolean) => void
  setLocale: (locale: SupportedLocale) => void
  setBiometricLock: (v: boolean) => void
  setAnonymousDiagnosticsEnabled: (v: boolean) => void
  setCrashReportingNoticeDismissed: (v: boolean) => void
  setDiagnosticsTermsAccepted: (key: string) => void
  /** Appends now() to the impression history (spec §14 frequency tracking). */
  recordPostFeedbackDiagnosticsSuggestionImpression: () => void
  setRowPreviewMode: (v: RowPreviewMode) => void
  setRowPathDisplay: (v: RowPathDisplay) => void
  setRowServerIndicator: (v: RowServerIndicator) => void
  setRowServerChipVariant: (v: RowServerChipVariant) => void
  setRowPreviewModalCount: (v: RowPreviewModalCount) => void
  autoNameFromMessage: boolean
  setAutoNameFromMessage: (v: boolean) => void
  sessionView: 'chat' | 'terminal'
  setSessionView: (v: 'chat' | 'terminal') => void
  messageDirection: MessageDirection
  setMessageDirection: (v: MessageDirection) => void
  hydrate: () => Promise<void>
}

const DEFAULT_NOTIFICATIONS: NotificationPreferences = {
  waitingInput: true,
  sessionFailed: true,
  quietHoursEnabled: false,
  quietHoursFrom: '22:00',
  quietHoursTo: '08:00',
  quietHoursDays: {},
}

interface PersistedSettings {
  // Retired ids are mapped by LEGACY_THEME_IDS on hydrate.
  colorScheme: ThemeId | LegacyThemeId
  notifications: StoredNotificationPreferences
  historyMessageDisplay: 'first' | 'last'
  addServerAction: AddServerAction
  // Stored as `sessionLeaveAction` until 2026-09-22. The key moved so every
  // install drops its old choice once and lands on Keep running.
  leaveAction: SessionLeaveAction
  skipLeaveNotice: boolean
  sessionsLayout: SessionsLayout
  sessionsTreeView: boolean
  boardOpen: boolean
  sidebarCollapsed: boolean
  sidebarWidth: number
  boardColumn: BoardColumnId | null
  terminalRenderMarkdown: boolean
  showProviderVersionWarning: boolean
  multiAgentSessions: boolean
  locale: SupportedLocale
  biometricLock: boolean
  anonymousDiagnosticsEnabled: boolean
  crashReportingNoticeDismissed: boolean
  diagnosticsTermsAccepted: string | null
  onboardingDiagnosticsExperimentVariant: 'treatment' | 'control' | null
  postFeedbackDiagnosticsSuggestionImpressions: number[]
  rowPreviewMode: RowPreviewMode
  rowPathDisplay: RowPathDisplay
  rowServerIndicator: RowServerIndicator
  rowServerChipVariant: RowServerChipVariant
  rowPreviewModalCount: RowPreviewModalCount
  autoNameFromMessage: boolean
  sessionView: 'chat' | 'terminal'
  messageDirection: MessageDirection
}

// Tree and Hub folded into Projects; Classic became Now. A persisted value
// from before that split still has to land on a view that exists.
function coerceSessionsLayout(value: string | undefined): SessionsLayout {
  return value === 'projects' || value === 'hub' || value === 'tree' ? 'projects' : 'now'
}

function coerceMessageDirection(value: string | undefined): MessageDirection | null {
  switch (value) {
    case 'app':
    case 'ltr':
    case 'rtl':
    case 'auto':
      return value
    default:
      return null
  }
}

// The board column was persisted as 'observed' before it was renamed 'external'.
function coerceBoardColumn(value: string | null | undefined): BoardColumnId | null {
  switch (value) {
    case 'needsYou':
    case 'working':
    case 'external':
    case 'earlier':
      return value
    case 'observed':
      return 'external'
    default:
      return null
  }
}

export const useSettingsStore = create<SettingsStore>((set) => ({
  colorScheme: 'dark',
  completedSessionFadeMs: 60000,
  terminalMaxLines: 5000,
  notifications: DEFAULT_NOTIFICATIONS,
  historyMessageDisplay: 'first',
  addServerAction: 'ask',
  sessionLeaveAction: DEFAULT_SESSION_LEAVE_ACTION,
  skipLeaveNotice: false,
  sessionsLayout: 'now',
  sessionsTreeView: false,
  boardOpen: false,
  sidebarCollapsed: false,
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  boardColumn: null,
  terminalRenderMarkdown: true,
  showProviderVersionWarning: false,
  multiAgentSessions: false,
  locale: DEFAULT_LOCALE,
  biometricLock: false,
  anonymousDiagnosticsEnabled: false,
  crashReportingNoticeDismissed: false,
  diagnosticsTermsAccepted: null,
  hydrated: false,
  onboardingDiagnosticsExperimentVariant: null,
  postFeedbackDiagnosticsSuggestionImpressions: [],
  autoNameFromMessage: true,
  sessionView: 'chat',
  messageDirection: 'app',

  // Conversation row defaults (locked in plan §13).
  rowPreviewMode: 'auto',
  rowPathDisplay: 'smart',
  rowServerIndicator: 'auto',
  rowServerChipVariant: 'label',
  rowPreviewModalCount: 10,

  setColorScheme: (colorScheme) => set({ colorScheme }),
  setCompletedSessionFadeMs: (completedSessionFadeMs) => set({ completedSessionFadeMs }),
  setTerminalMaxLines: (terminalMaxLines) => set({ terminalMaxLines }),
  setNotifications: (prefs) =>
    set((state) => ({
      notifications: { ...state.notifications, ...prefs },
    })),
  setHistoryMessageDisplay: (historyMessageDisplay) => set({ historyMessageDisplay }),
  setAddServerAction: (addServerAction) => set({ addServerAction }),
  setSessionLeaveAction: (sessionLeaveAction) => set({ sessionLeaveAction }),
  setSkipLeaveNotice: (skipLeaveNotice) => set({ skipLeaveNotice }),
  setSessionsLayout: (sessionsLayout) => set({ sessionsLayout }),
  setSessionsTreeView: (sessionsTreeView) => set({ sessionsTreeView }),
  setBoardOpen: (boardOpen) => set({ boardOpen }),
  setSidebarCollapsed: (sidebarCollapsed) => set({ sidebarCollapsed }),
  setSidebarWidth: (sidebarWidth) => set({ sidebarWidth: clampSidebarWidth(sidebarWidth) }),
  setBoardColumn: (boardColumn) => set({ boardColumn }),
  setTerminalRenderMarkdown: (terminalRenderMarkdown) => set({ terminalRenderMarkdown }),
  setShowProviderVersionWarning: (showProviderVersionWarning) =>
    set({ showProviderVersionWarning }),
  setMultiAgentSessions: (multiAgentSessions) => set({ multiAgentSessions }),
  setLocale: (locale) => set({ locale }),
  setBiometricLock: (biometricLock) => set({ biometricLock }),
  setAnonymousDiagnosticsEnabled: (anonymousDiagnosticsEnabled) => set({ anonymousDiagnosticsEnabled }),
  setCrashReportingNoticeDismissed: (crashReportingNoticeDismissed) =>
    set({ crashReportingNoticeDismissed }),
  setDiagnosticsTermsAccepted: (diagnosticsTermsAccepted) => set({ diagnosticsTermsAccepted }),
  recordPostFeedbackDiagnosticsSuggestionImpression: () =>
    set((state) => ({
      postFeedbackDiagnosticsSuggestionImpressions: [
        ...state.postFeedbackDiagnosticsSuggestionImpressions,
        Date.now(),
      ],
    })),
  setAutoNameFromMessage: (autoNameFromMessage) => set({ autoNameFromMessage }),
  setSessionView: (sessionView) => set({ sessionView }),
  setMessageDirection: (messageDirection) => set({ messageDirection }),
  setRowPreviewMode: (rowPreviewMode) => set({ rowPreviewMode }),
  setRowPathDisplay: (rowPathDisplay) => set({ rowPathDisplay }),
  setRowServerIndicator: (rowServerIndicator) => set({ rowServerIndicator }),
  setRowServerChipVariant: (rowServerChipVariant) => set({ rowServerChipVariant }),
  setRowPreviewModalCount: (rowPreviewModalCount) => set({ rowPreviewModalCount }),
  hydrate: async () => {
    try {
      const raw = await AsyncStorage.getItem(ASYNC_KEY_SETTINGS)
      const parsed = raw ? (JSON.parse(raw) as Partial<PersistedSettings>) : {}
      set((state) => ({
        colorScheme: isLegacyThemeId(parsed.colorScheme)
          ? LEGACY_THEME_IDS[parsed.colorScheme]
          : isValidThemeId(parsed.colorScheme)
            ? parsed.colorScheme
            : state.colorScheme,
        notifications: migrateNotificationPrefs(parsed.notifications, state.notifications),
        historyMessageDisplay: parsed.historyMessageDisplay ?? state.historyMessageDisplay,
        addServerAction: parsed.addServerAction ?? state.addServerAction,
        sessionLeaveAction: coerceSessionLeaveAction(
          parsed.leaveAction ?? state.sessionLeaveAction,
        ),
        skipLeaveNotice: parsed.skipLeaveNotice ?? state.skipLeaveNotice,
        sessionsLayout: coerceSessionsLayout(parsed.sessionsLayout),
        sessionsTreeView: parsed.sessionsTreeView ?? state.sessionsTreeView,
        boardOpen: parsed.boardOpen ?? state.boardOpen,
        sidebarCollapsed: parsed.sidebarCollapsed ?? state.sidebarCollapsed,
        sidebarWidth: clampSidebarWidth(parsed.sidebarWidth ?? state.sidebarWidth),
        boardColumn: coerceBoardColumn(parsed.boardColumn) ?? state.boardColumn,
        terminalRenderMarkdown: parsed.terminalRenderMarkdown ?? state.terminalRenderMarkdown,
        showProviderVersionWarning:
          parsed.showProviderVersionWarning ?? state.showProviderVersionWarning,
        multiAgentSessions: parsed.multiAgentSessions ?? state.multiAgentSessions,
        locale: SUPPORTED_LOCALES.some(({ code }) => code === parsed.locale)
          ? parsed.locale
          : DEFAULT_LOCALE,
        biometricLock: parsed.biometricLock ?? state.biometricLock,
        anonymousDiagnosticsEnabled: parsed.anonymousDiagnosticsEnabled ?? state.anonymousDiagnosticsEnabled,
        crashReportingNoticeDismissed:
          parsed.crashReportingNoticeDismissed ?? state.crashReportingNoticeDismissed,
        diagnosticsTermsAccepted: parsed.diagnosticsTermsAccepted ?? state.diagnosticsTermsAccepted,
        // Assigned once, ever, for this installation (spec §7). Preference
        // order: what's already persisted > what's already in memory (guards
        // a second hydrate() before the first assignment finishes persisting)
        // > a fresh 40/60 assignment. EXPO_PUBLIC_FORCE_DIAGNOSTICS_VARIANT=1
        // pins the treatment arm so the onboarding toggle can be exercised on a
        // device without reinstalling until the 40% draw lands. To show the
        // consent UI after that assignment is already persisted, use
        // EXPO_PUBLIC_QA_FORCE_DIAGNOSTICS_CONSENT_UI=1 in a __DEV__ bundle
        // (render-time, not persist-time; inert in Release).
        onboardingDiagnosticsExperimentVariant:
          parsed.onboardingDiagnosticsExperimentVariant ??
          state.onboardingDiagnosticsExperimentVariant ??
          (process.env.EXPO_PUBLIC_FORCE_DIAGNOSTICS_VARIANT === '1'
            ? 'treatment'
            : Math.random() < 0.4
              ? 'treatment'
              : 'control'),
        postFeedbackDiagnosticsSuggestionImpressions:
          parsed.postFeedbackDiagnosticsSuggestionImpressions ??
          state.postFeedbackDiagnosticsSuggestionImpressions,
        autoNameFromMessage: parsed.autoNameFromMessage ?? state.autoNameFromMessage,
        sessionView:
          parsed.sessionView === 'chat' || parsed.sessionView === 'terminal'
            ? parsed.sessionView
            : state.sessionView,
        messageDirection: coerceMessageDirection(parsed.messageDirection) ?? state.messageDirection,
        rowPreviewMode: parsed.rowPreviewMode ?? state.rowPreviewMode,
        rowPathDisplay: parsed.rowPathDisplay ?? state.rowPathDisplay,
        rowServerIndicator: parsed.rowServerIndicator ?? state.rowServerIndicator,
        rowServerChipVariant: parsed.rowServerChipVariant ?? state.rowServerChipVariant,
        rowPreviewModalCount: parsed.rowPreviewModalCount ?? state.rowPreviewModalCount,
      }))
    } catch {
      // storage unavailable or corrupted — ignore
    }
    set({ hydrated: true })
  },
}))

export function persistSettingsNow(): Promise<void> {
  const state = useSettingsStore.getState()
  const payload: PersistedSettings = {
    colorScheme: state.colorScheme,
    notifications: state.notifications,
    historyMessageDisplay: state.historyMessageDisplay,
    addServerAction: state.addServerAction,
    leaveAction: state.sessionLeaveAction,
    skipLeaveNotice: state.skipLeaveNotice,
    sessionsLayout: state.sessionsLayout,
    sessionsTreeView: state.sessionsTreeView,
    boardOpen: state.boardOpen,
    sidebarCollapsed: state.sidebarCollapsed,
    sidebarWidth: state.sidebarWidth,
    boardColumn: state.boardColumn,
    terminalRenderMarkdown: state.terminalRenderMarkdown,
    showProviderVersionWarning: state.showProviderVersionWarning,
    multiAgentSessions: state.multiAgentSessions,
    locale: state.locale,
    biometricLock: state.biometricLock,
    anonymousDiagnosticsEnabled: state.anonymousDiagnosticsEnabled,
    crashReportingNoticeDismissed: state.crashReportingNoticeDismissed,
    diagnosticsTermsAccepted: state.diagnosticsTermsAccepted,
    onboardingDiagnosticsExperimentVariant: state.onboardingDiagnosticsExperimentVariant,
    postFeedbackDiagnosticsSuggestionImpressions: state.postFeedbackDiagnosticsSuggestionImpressions,
    autoNameFromMessage: state.autoNameFromMessage,
    sessionView: state.sessionView,
    messageDirection: state.messageDirection,
    rowPreviewMode: state.rowPreviewMode,
    rowPathDisplay: state.rowPathDisplay,
    rowServerIndicator: state.rowServerIndicator,
    rowServerChipVariant: state.rowServerChipVariant,
    rowPreviewModalCount: state.rowPreviewModalCount,
  }
  return AsyncStorage.setItem(ASYNC_KEY_SETTINGS, JSON.stringify(payload))
}

useSettingsStore.subscribe(() => {
  persistSettingsNow().catch(() => {})
})
