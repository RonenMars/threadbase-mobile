/* global expect, jest */
/* eslint-disable react/display-name */

const matchers = require('@testing-library/react-native/matchers')
expect.extend(matchers)

require('./test-utils/i18n-setup')

global.__DEV__ = true

// gesture-handler v3 calls native installUIRuntimeBindings at import; its
// jestSetup stubs the native module so that NOOP doesn't throw under Jest.
require('react-native-gesture-handler/jestSetup')

// query-client wires onlineManager to NetInfo at import; without a stub the
// native module yields undefined state and the listener throws. Default to
// "connected"; per-file mocks (e.g. query-client.test) override to drive
// connectivity transitions.
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    addEventListener: jest.fn(() => jest.fn()),
    fetch: jest.fn(() =>
      Promise.resolve({ isConnected: true, isInternetReachable: true }),
    ),
  },
}))

// ─── expo-router ─────────────────────────────────────────────────────────────
jest.mock('expo-router', () => {
  const React = require('react')
  return {
    useRouter: jest.fn(() => ({
      push: jest.fn(),
      replace: jest.fn(),
      back: jest.fn(),
      navigate: jest.fn(),
      setParams: jest.fn(),
      canGoBack: jest.fn(() => true),
    })),
    useLocalSearchParams: jest.fn(() => ({})),
    useGlobalSearchParams: jest.fn(() => ({})),
    useNavigation: jest.fn(() => ({ setOptions: jest.fn(), addListener: jest.fn(() => jest.fn()) })),
    useSegments: jest.fn(() => []),
    usePathname: jest.fn(() => '/'),
    // Screens are always focused under test — run the effect on mount and
    // return its cleanup so blur/unmount tears the interval down.
    useFocusEffect: (cb) => {
      React.useEffect(() => cb(), [cb])
    },
    useIsFocused: jest.fn(() => true),
    router: { push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => true) },
    Redirect: () => null,
    Link: ({ children }) => children,
    Stack: { Screen: () => null },
    Tabs: { Screen: () => null },
  }
})

// ─── expo-haptics ────────────────────────────────────────────────────────────
jest.mock('expo-haptics', () => ({
  selectionAsync: jest.fn().mockResolvedValue(undefined),
  impactAsync: jest.fn().mockResolvedValue(undefined),
  notificationAsync: jest.fn().mockResolvedValue(undefined),
  ImpactFeedbackStyle: { Light: 'Light', Medium: 'Medium', Heavy: 'Heavy' },
  NotificationFeedbackType: { Success: 'Success', Warning: 'Warning', Error: 'Error' },
}))

// ─── react-native-context-menu-view ─────────────────────────────────────────
// Native-only menu; tests drive it through onPress with a fake nativeEvent.
jest.mock('react-native-context-menu-view', () => {
  const { View } = require('react-native')
  return { __esModule: true, default: View }
})

// ─── Modal ───────────────────────────────────────────────────────────────────
// iOS reports a Modal's exit through onDismiss, which the preset mock never
// emits. useModalTransition would then wait out its fallback timeout, so every
// hand-off from one native surface to the next would stall for a second.
jest.mock('react-native/Libraries/Modal/Modal', () => {
  const React = require('react')
  const mockComponent = jest.requireActual('@react-native/jest-preset/jest/mockComponent').default
  const Base = mockComponent('react-native/Libraries/Modal/Modal', null, true)
  function Modal(props) {
    const { visible, onDismiss } = props
    const shown = React.useRef(visible !== false)
    React.useEffect(() => {
      const wasShown = shown.current
      shown.current = visible !== false
      if (wasShown && visible === false) onDismiss?.()
    }, [visible, onDismiss])
    return visible === false ? null : React.createElement(Base, props, props.children)
  }
  return { __esModule: true, default: Modal }
})

// ─── expo-clipboard ──────────────────────────────────────────────────────────
jest.mock('expo-clipboard', () => ({
  setStringAsync: jest.fn().mockResolvedValue(undefined),
  getStringAsync: jest.fn().mockResolvedValue(''),
}))

// ─── expo-camera ─────────────────────────────────────────────────────────────
// The real `useCameraPermissions` hook resolves its initial status
// asynchronously, which fires a setState after Jest tears the test down and
// floods CI logs with "update to PairScannerModal was not wrapped in act(...)"
// warnings. Returning a synchronous granted-permission tuple avoids the
// post-teardown setState entirely.
//
// The tuple must keep a STABLE reference across renders, mirroring the real
// hook. Consumers (usePermissionsStatus) put `cameraPermission` in a useEffect
// dependency array; a fresh object per call would make that effect's setState
// re-run every render → "Maximum update depth exceeded".
//
// The tuple has THREE elements, like the real hook: the third is the
// non-prompting getter that re-reads OS state. A two-element mock silently
// hands `undefined` to any caller that destructures it, so the mock has to
// mirror the real shape or it tests a different API than the one that ships.
jest.mock('expo-camera', () => {
  const React = require('react')
  const cameraPermission = { granted: true, canAskAgain: true, status: 'granted' }
  const requestCameraPermission = jest.fn().mockResolvedValue(cameraPermission)
  const getCameraPermission = jest.fn().mockResolvedValue(cameraPermission)
  const cameraPermissionTuple = [
    cameraPermission,
    requestCameraPermission,
    getCameraPermission,
  ]
  return {
    CameraView: ({ children }) => React.createElement('CameraView', null, children),
    useCameraPermissions: () => cameraPermissionTuple,
  }
})

// ─── expo-secure-store ───────────────────────────────────────────────────────
// The accessibility constants are numbers the native module supplies, so a mock
// that omits them makes every one of them `undefined` — and an assertion that a
// key was stored device-only would then pass just as happily on the iCloud-
// syncing default. Distinct values are what make that assertion mean something.
jest.mock('expo-secure-store', () => ({
  setItemAsync: jest.fn().mockResolvedValue(undefined),
  getItemAsync: jest.fn().mockResolvedValue(null),
  deleteItemAsync: jest.fn().mockResolvedValue(undefined),
  WHEN_UNLOCKED: 5,
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
}))

// ─── expo-device ─────────────────────────────────────────────────────────────
// Tests exercise the real-device code path (simulators are guarded out).
jest.mock('expo-device', () => ({
  get isDevice() {
    return true
  },
}))

// ─── @react-native-async-storage ─────────────────────────────────────────────
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    setItem: jest.fn().mockResolvedValue(undefined),
    getItem: jest.fn().mockResolvedValue(null),
    removeItem: jest.fn().mockResolvedValue(undefined),
    clear: jest.fn().mockResolvedValue(undefined),
    getAllKeys: jest.fn().mockResolvedValue([]),
    multiGet: jest.fn().mockResolvedValue([]),
    multiSet: jest.fn().mockResolvedValue(undefined),
  },
}))

// ─── expo-widgets / live activity ────────────────────────────────────────────
// The widget module is mocked rather than `expo-widgets` itself: its layout
// carries the `'widget'` directive, which only Babel's widget transform can
// resolve — under Jest the JSX would reference undefined SwiftUI globals.
// `start()` returns a fresh handle per call so eviction tests can assert which
// activity was ended.
jest.mock('@/widgets/SessionLiveActivity', () => ({
  __esModule: true,
  default: {
    start: jest.fn(() => ({
      update: jest.fn().mockResolvedValue(undefined),
      end: jest.fn().mockResolvedValue(undefined),
      getPushToken: jest.fn().mockResolvedValue(null),
    })),
    getInstances: jest.fn(() => []),
  },
}))

// ─── expo-notifications ──────────────────────────────────────────────────────
jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  getPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  getExpoPushTokenAsync: jest.fn().mockResolvedValue({ data: 'ExponentPushToken[test-token]' }),
  scheduleNotificationAsync: jest.fn().mockResolvedValue('notification-id'),
  addNotificationReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  // Cold-start read-back: null means "the app was not launched by a tap".
  getLastNotificationResponseAsync: jest.fn().mockResolvedValue(null),
  setNotificationChannelAsync: jest.fn().mockResolvedValue(null),
  getNotificationChannelAsync: jest.fn().mockResolvedValue(null),
  dismissNotificationAsync: jest.fn().mockResolvedValue(undefined),
  getPresentedNotificationsAsync: jest.fn().mockResolvedValue([]),
  setBadgeCountAsync: jest.fn().mockResolvedValue(undefined),
  AndroidImportance: { NONE: 0, HIGH: 5, DEFAULT: 3 },
}))

// ─── expo-image-picker ───────────────────────────────────────────────────────
jest.mock('expo-image-picker', () => ({
  getMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  requestMediaLibraryPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  requestCameraPermissionsAsync: jest.fn().mockResolvedValue({ granted: true }),
  launchImageLibraryAsync: jest.fn().mockResolvedValue({ canceled: true, assets: [] }),
  launchCameraAsync: jest.fn().mockResolvedValue({ canceled: true, assets: [] }),
}))

// ─── expo-image-manipulator ──────────────────────────────────────────────────
jest.mock('expo-image-manipulator', () => ({
  __esModule: true,
  manipulateAsync: jest.fn().mockResolvedValue({ uri: 'file:///tmp/shot.jpg', width: 1400, height: 900 }),
  SaveFormat: { JPEG: 'jpeg', PNG: 'png', WEBP: 'webp' },
}))

// ─── expo-file-system/legacy ─────────────────────────────────────────────────
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn().mockResolvedValue({ exists: true, size: 120000 }),
  readAsStringAsync: jest.fn().mockResolvedValue(''),
  EncodingType: { Base64: 'base64' },
}))

// ─── @shopify/flash-list ──────────────────────────────────────────────────────
jest.mock('@shopify/flash-list', () => {
  const React = require('react')
  const { FlatList } = require('react-native')
  // Shared across instances so a test can assert that something scrolled the
  // list; exposed as __scrollToEndMock.
  const scrollToEnd = jest.fn()
  // The props each list received on its latest render, keyed by testID, so a
  // test can assert prop identity (e.g. a memoized renderItem) at the FlashList
  // boundary. The host view can't be used for that: RN's FlatList hands its
  // ScrollView a fresh renderItem wrapper on every render outside strict mode.
  const propsByTestId = {}
  return {
    __esModule: true,
    __scrollToEndMock: scrollToEnd,
    __propsByTestId: propsByTestId,
    // Real FlashList's imperative scroll methods resolve offscreen indices
    // internally and never throw FlatList's getItemLayout invariant. Expose
    // no-op scroll stubs on the ref so tests that call scrollToIndex/End/Offset
    // (e.g. search-match nav) don't trip that FlatList-only invariant.
    FlashList: React.forwardRef((props, ref) => {
      const innerRef = React.useRef(null)
      React.useImperativeHandle(ref, () => ({
        scrollToIndex: () => Promise.resolve(),
        scrollToEnd,
        scrollToOffset: () => {},
      }))
      // Real FlashList fires onLoad once it has drawn items; the skeleton gate
      // depends on it. FlatList has no such callback, so emit it once on mount
      // (skipped when a ListEmptyComponent would render, matching real behavior).
      // onStartReached / maintainVisibleContentPosition / drawDistance are
      // forwarded so tests can assert chat-list config and fire the backward-
      // scroll trigger; FlatList ignores the ones it doesn't implement.
      const { onLoad, ...flatProps } = props
      if (props.testID) propsByTestId[props.testID] = props
      React.useEffect(() => {
        if (onLoad && (props.data?.length ?? 0) > 0) onLoad({ elapsedTimeInMs: 0 })
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [])
      return React.createElement(FlatList, { ...flatProps, ref: innerRef })
    }),
    // Stubs for FlashList v2 hooks consumers (ToolCard, ThinkingCard, DiffViewer).
    // Both reduce to plain React.useState under test: dep-based reset and
    // layout notifications don't apply to a FlatList-based mock.
    useRecyclingState: (initial) => React.useState(typeof initial === 'function' ? initial() : initial),
    useLayoutState: (initial) => React.useState(typeof initial === 'function' ? initial() : initial),
  }
})

// ─── @gorhom/bottom-sheet ────────────────────────────────────────────────────
jest.mock('@gorhom/bottom-sheet', () => {
  const React = require('react')
  const { View, TextInput } = require('react-native')
  const MockBottomSheet = React.forwardRef(({ children, backdropComponent, ...props }, ref) => {
    React.useImperativeHandle(ref, () => ({
      expand: jest.fn(),
      collapse: jest.fn(),
      close: jest.fn(),
      snapToIndex: jest.fn(),
    }))
    // Render the backdrop the way the real sheet does, so tests can assert on it.
    const backdrop = backdropComponent
      ? React.createElement(backdropComponent, { animatedIndex: 0, animatedPosition: 0, style: {} })
      : null
    return React.createElement(View, { ...props, testID: 'bottom-sheet' }, backdrop, children)
  })
  return {
    __esModule: true,
    default: MockBottomSheet,
    BottomSheetView: ({ children }) => React.createElement(View, {}, children),
    BottomSheetBackdrop: (props) =>
      React.createElement(View, { ...props, testID: 'bottom-sheet-backdrop' }),
    BottomSheetScrollView: ({ children }) => React.createElement(View, {}, children),
    BottomSheetFlatList: React.forwardRef((props, ref) => {
      const { FlatList } = require('react-native')
      return React.createElement(FlatList, { ...props, ref })
    }),
    BottomSheetTextInput: (props) => React.createElement(TextInput, props),
    useBottomSheet: () => ({ expand: jest.fn(), collapse: jest.fn(), close: jest.fn() }),
  }
})

// ─── react-native-draggable-flatlist ─────────────────────────────────────────
jest.mock('react-native-draggable-flatlist', () => {
  const React = require('react')
  const { View } = require('react-native')
  const listMock = (testID) => ({ data = [], renderItem }) =>
    React.createElement(
      View,
      { testID },
      data.map((item, index) =>
        renderItem({ item, index, drag: jest.fn(), isActive: false, getIndex: () => index })
      )
    )
  return {
    __esModule: true,
    default: listMock('draggable-flatlist'),
    NestableDraggableFlatList: listMock('draggable-flatlist'),
    NestableScrollContainer: ({ children, ...props }) => React.createElement(View, props, children),
  }
})

// ─── ReanimatedSwipeable ─────────────────────────────────────────────────────
// The real one reads shared values the reanimated mock does not provide. Rows
// render closed; tests that need the action panels opt in with
// `global.__renderSwipeActions = true`.
jest.mock('react-native-gesture-handler/ReanimatedSwipeable', () => {
  const React = require('react')
  const { View } = require('react-native')
  const methods = { close: jest.fn(), openLeft: jest.fn(), openRight: jest.fn(), reset: jest.fn() }
  const Swipeable = ({ children, renderLeftActions, renderRightActions, testID }) =>
    React.createElement(
      View,
      { testID },
      global.__renderSwipeActions && renderLeftActions ? renderLeftActions(null, null, methods) : null,
      children,
      global.__renderSwipeActions && renderRightActions ? renderRightActions(null, null, methods) : null,
    )
  return { __esModule: true, default: Swipeable }
})

// ─── react-native-safe-area-context ──────────────────────────────────────────
jest.mock('react-native-safe-area-context', () => {
  const React = require('react')
  const { View } = require('react-native')
  return {
    __esModule: true,
    SafeAreaView: ({ children, ...props }) => React.createElement(View, props, children),
    SafeAreaProvider: ({ children }) => React.createElement(View, {}, children),
    useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 375, height: 812 }),
    initialWindowMetrics: {
      insets: { top: 0, right: 0, bottom: 0, left: 0 },
      frame: { x: 0, y: 0, width: 375, height: 812 },
    },
  }
})

// ─── react-native-pager-view ─────────────────────────────────────────────────
jest.mock('react-native-pager-view', () => {
  const React = require('react')
  const { View } = require('react-native')
  return {
    __esModule: true,
    default: React.forwardRef(({ children }, ref) => React.createElement(View, { ref }, children)),
  }
})

// ─── expo-constants ──────────────────────────────────────────────────────────
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    expoConfig: {
      version: '1.0.0',
      ios: { buildNumber: '1' },
      android: { versionCode: 1 },
    },
  },
}))

// ─── expo-mail-composer ──────────────────────────────────────────────────────
jest.mock('expo-mail-composer', () => ({
  __esModule: true,
  isAvailableAsync: jest.fn().mockResolvedValue(true),
  composeAsync: jest.fn().mockResolvedValue({ status: 'sent' }),
  MailComposerStatus: {
    UNDETERMINED: 'undetermined',
    SENT: 'sent',
    SAVED: 'saved',
    CANCELLED: 'cancelled',
  },
}))

// ─── expo-updates ────────────────────────────────────────────────────────────
jest.mock('expo-updates', () => ({
  __esModule: true,
  reloadAsync: jest.fn().mockResolvedValue(undefined),
  updateId: null,
  channel: null,
  runtimeVersion: '1.0.0',
  isEmbeddedLaunch: true,
}))

// ─── @sentry/react-native ────────────────────────────────────────────────────
// A lightweight mock that records init/close/setUser/setTag and lets tests
// drive the beforeSend/beforeBreadcrumb hooks the service passes in. No native
// module is loaded.
jest.mock('@sentry/react-native', () => {
  const scope = {
    setUser: jest.fn(),
    setTag: jest.fn(),
    setTags: jest.fn(),
    setContext: jest.fn(),
    setExtra: jest.fn(),
  }
  return {
    __esModule: true,
    init: jest.fn(),
    close: jest.fn().mockResolvedValue(true),
    flush: jest.fn().mockResolvedValue(true),
    captureException: jest.fn(() => 'evt_exception'),
    captureMessage: jest.fn(() => 'evt_message'),
    captureFeedback: jest.fn(() => 'evt_feedback'),
    lastEventId: jest.fn(() => undefined),
    addBreadcrumb: jest.fn(),
    getGlobalScope: jest.fn(() => scope),
    getCurrentScope: jest.fn(() => scope),
    setUser: jest.fn(),
    setTag: jest.fn(),
    setTags: jest.fn(),
    withScope: jest.fn((cb) => cb(scope)),
    wrap: jest.fn((c) => c),
    mobileReplayIntegration: jest.fn(() => ({ name: 'MobileReplay' })),
    expoRouterIntegration: jest.fn(() => ({ name: 'ExpoRouter' })),
    httpClientIntegration: jest.fn(() => ({ name: 'HttpClient' })),
    getClient: jest.fn(() => undefined),
    spanToJSON: jest.fn(() => ({})),
    metrics: { count: jest.fn(), gauge: jest.fn(), distribution: jest.fn() },
    logger: { info: jest.fn() },
    ErrorBoundary: ({ children }) => children,
    __scope: scope,
  }
})

// ─── expo-router/react-navigation (useHeaderHeight escape hatch) ─────────────
// SDK 56: useHeaderHeight moved here from @react-navigation/elements (which is
// no longer a direct dep). See app usage at components/servers/AddServerScreen.tsx.
jest.mock('expo-router/react-navigation', () => ({
  useHeaderHeight: () => 44,
  usePreventRemove: jest.fn(),
}))

// ─── expo-speech-recognition ─────────────────────────────────────────────────
jest.mock('expo-speech-recognition', () => ({
  ExpoSpeechRecognitionModule: {
    getPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
    requestPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
    start: jest.fn(),
    stop: jest.fn(),
    abort: jest.fn(),
  },
  useSpeechRecognitionEvent: jest.fn(),
}))

// ─── react-native-keyboard-controller ────────────────────────────────────────
jest.mock('react-native-keyboard-controller', () => {
  const React = require('react')
  return {
    // Keyboard worklets do nothing here; a suite that needs to drive them
    // registers its own mock (see LiveConversationView.test.tsx).
    useKeyboardHandler: () => {},
    KeyboardProvider: ({ children }) => children,
    KeyboardAwareScrollView: React.forwardRef(({ children, contentContainerStyle, ...props }, ref) =>
      React.createElement('ScrollView', { ...props, contentContainerStyle, ref }, children)
    ),
    KeyboardAvoidingView: ({ children, ...props }) => React.createElement('View', props, children),
    useReanimatedKeyboardAnimation: () => ({
      height: { value: 0 },
      progress: { value: 0 },
    }),
    useKeyboardState: (selector) => {
      const state = { isVisible: false, height: 0 }
      return selector ? selector(state) : state
    },
  }
})

// ─── WebSocket global (for ws-client tests) ──────────────────────────────────
global.WebSocket = global.WebSocket || class {}

// ─── ThemeContext ─────────────────────────────────────────────────────────────
// All tests run with the dark theme so components using useTheme() don't
// require a ThemeProvider wrapper in test renders.
jest.mock('@/contexts/ThemeContext', () => {
  const { dark } = require('./constants/theme')
  return {
    useTheme: () => dark,
    useIsGlass: () => dark.glass !== undefined,
    ThemeProvider: ({ children }) => children,
  }
})
