/**
 * ChatComposer — extracted bubble-chat composer.
 *
 * Covers feature parity with the old terminal composer plus PR #141's
 * full-screen expand modal: text input, send, attach, mic, and expand/minimize.
 */
import React from 'react'
import { AppState, Dimensions, Keyboard, Platform, StyleSheet, TextInput, View, type ViewStyle } from 'react-native'
import { fireEvent, screen, cleanup, within } from '@testing-library/react-native'
import { ChatComposer, type ChatComposerProps } from '@/components/conversation/ChatComposer'
import { HeaderOverflowMenu } from '@/components/shared/HeaderOverflowMenu'
import { spacing } from '@/constants/theme'
import { lendComposerFocus, returnComposerFocus } from '@/hooks/useComposerFocus'
import { DirectionRoot } from '@/lib/direction-root'
import { renderWithI18n } from '@/test-utils/render'
import { openComposerMenu, pressComposerMenuItem } from '@/test-utils/composer-menu'
import i18n from '@/test-utils/i18n-setup'

// Capture every AppState 'change' listener so a test can drive a background →
// active transition, mirroring SessionScreen.holdOnBackground.test.tsx.
let appStateListeners: ((s: string) => void)[] = []
const fireAppState = (s: string) => appStateListeners.forEach((l) => l(s))

// useKeyboardInset reads the keyboard height; a mutable mock lets a test open
// the keyboard under the expanded editor.
const mockKeyboardHeight = { value: 0 }
// The keyboard's progress drives the composer's bottom gap; a mutable mock lets a
// test read the gap part-way through the animation. Safe-area bottom is non-zero
// so the resting pad and the open gap are distinguishable.
const mockKeyboardProgress = { value: 0 }
let mockKeyboardVisible = false
const MockView = View
jest.mock('react-native-keyboard-controller', () => ({
  OverKeyboardView: ({ visible, children }: { visible: boolean; children: React.ReactNode }) =>
    visible ? <MockView testID="over-keyboard">{children}</MockView> : null,
  useKeyboardState: (selector: (s: { isVisible: boolean }) => unknown) => selector({ isVisible: mockKeyboardVisible }),
  useReanimatedKeyboardAnimation: () => ({ height: mockKeyboardHeight, progress: mockKeyboardProgress }),
}))
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }),
}))

function makeProps(overrides: Partial<ChatComposerProps> = {}): ChatComposerProps {
  return {
    value: '',
    onChangeText: jest.fn(),
    onSend: jest.fn(),
    onAttach: jest.fn(),
    attachments: [],
    onRemoveAttachment: jest.fn(),
    isUploading: false,
    attachError: null,
    sendError: null,
    disabled: false,
    voice: { listening: false, start: jest.fn(), stop: jest.fn() },
    micGranted: false,
    onToggleMic: jest.fn(),
    ...overrides,
  }
}

async function renderComposer(overrides?: Partial<ChatComposerProps>) {
  const props = makeProps(overrides)
  return { props, ...(await renderWithI18n(
    <DirectionRoot>
      <ChatComposer {...props} />
    </DirectionRoot>,
  )) }
}

describe('ChatComposer', () => {
  it('hides the keyboard from the more menu, and offers it only when the keyboard was open', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {})
    const visible = jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false)
    const closed = await renderComposer()
    await openComposerMenu()
    expect(screen.getByTestId('expand-input-button')).toBeTruthy()
    expect(screen.queryByTestId('hide-keyboard-item')).toBeNull()
    await closed.unmount()

    visible.mockReturnValue(true)
    const { props } = await renderComposer()
    await pressComposerMenuItem('hide-keyboard-item')
    expect(dismiss).toHaveBeenCalledTimes(1)
    expect(props.onChangeText).not.toHaveBeenCalled()
    visible.mockRestore()
    dismiss.mockRestore()
  })

  it('opens the more menu clear of the composer, not only of the dots icon', async () => {
    await renderComposer()
    const box = StyleSheet.flatten(screen.getByTestId('chat-more-button').props.style)
    expect(box).toMatchObject({ width: 52, minHeight: 44, borderWidth: 1 })
    await openComposerMenu()
    const menu = screen.getByTestId('expand-input-button').parent
    const menuBottom = Dimensions.get('window').height - StyleSheet.flatten(menu?.props.style).marginBottom
    // The dots box is measured at 600, and the composer's edge is its 8pt padding above that.
    expect(menuBottom).toBeLessThan(600 - spacing.sm)
  })

  // A Modal takes the iOS keyboard down, which drops the composer away from the menu.
  it('draws the more menu over the keyboard on iOS, and in a Modal elsewhere', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios')
    const ios = await renderComposer()
    expect(screen.queryByTestId('over-keyboard')).toBeNull()
    await openComposerMenu()
    expect(within(screen.getByTestId('over-keyboard')).getByTestId('expand-input-button')).toBeTruthy()
    expect(screen.queryByTestId('chat-more-button-modal')).toBeNull()
    await fireEvent.press(screen.getByTestId('chat-more-button-backdrop'))
    expect(screen.queryByTestId('over-keyboard')).toBeNull()
    await ios.unmount()

    const header = await renderWithI18n(<HeaderOverflowMenu testID="header-menu" items={[]} />)
    await fireEvent.press(screen.getByTestId('header-menu'))
    expect(screen.getByTestId('header-menu-modal')).toBeTruthy()
    await header.unmount()

    jest.replaceProperty(Platform, 'OS', 'android')
    await renderComposer()
    await openComposerMenu()
    expect(within(screen.getByTestId('chat-more-button-modal')).getByTestId('expand-input-button')).toBeTruthy()
    expect(screen.queryByTestId('over-keyboard')).toBeNull()
  })

  it('has a hide-keyboard button in the expanded editor, only while the keyboard is open', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {})
    mockKeyboardVisible = true
    const open = await renderComposer()
    expect(screen.queryByTestId('hide-keyboard-button')).toBeNull()
    await pressComposerMenuItem('expand-input-button')
    await fireEvent.press(screen.getByTestId('hide-keyboard-button'))
    expect(dismiss).toHaveBeenCalledTimes(1)
    await open.unmount()

    mockKeyboardVisible = false
    await renderComposer()
    await pressComposerMenuItem('expand-input-button')
    expect(screen.getByTestId('minimize-input-button')).toBeTruthy()
    expect(screen.queryByTestId('hide-keyboard-button')).toBeNull()
    dismiss.mockRestore()
  })

  it('grows the inline input to its content size, capped at 160', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios')
    await renderWithI18n(<ChatComposer {...makeProps()} value={'pasted\n'.repeat(30)} />)
    const input = screen.getByTestId('chat-message-input')
    await fireEvent(input, 'contentSizeChange', { nativeEvent: { contentSize: { width: 300, height: 96 } } })
    expect(StyleSheet.flatten(screen.getByTestId('chat-message-input').props.style).height).toBe(96)
    await fireEvent(input, 'contentSizeChange', { nativeEvent: { contentSize: { width: 300, height: 900 } } })
    expect(StyleSheet.flatten(screen.getByTestId('chat-message-input').props.style).height).toBe(160)
  })

  it('does not carry a stale content height across a clear, so the next paste is measured afresh', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios')
    function Composer() {
      const [value, setValue] = React.useState('pasted\n'.repeat(30))
      return <ChatComposer {...makeProps()} value={value} onChangeText={setValue} />
    }
    await renderWithI18n(<Composer />)
    const input = screen.getByTestId('chat-message-input')
    const sized = (height: number) => ({ nativeEvent: { contentSize: { width: 300, height } } })
    await fireEvent(input, 'contentSizeChange', sized(900))
    expect(StyleSheet.flatten(input.props.style).height).toBe(160)
    await fireEvent.changeText(input, '')
    await fireEvent(input, 'contentSizeChange', sized(20))
    await fireEvent.changeText(input, 'pasted\n'.repeat(30))
    expect(StyleSheet.flatten(input.props.style).height).toBeUndefined()
  })

  it('releases the pinned height on each keystroke on iOS so the next layout re-measures', async () => {
    // Fabric iOS reports a content size only when Yoga lays the view out, and a pinned height never
    // changes the layout, so typing into a pinned input would never be measured again.
    jest.replaceProperty(Platform, 'OS', 'ios')
    function Composer() {
      const [value, setValue] = React.useState('first')
      return <ChatComposer {...makeProps()} value={value} onChangeText={setValue} />
    }
    await renderWithI18n(<Composer />)
    const input = screen.getByTestId('chat-message-input')
    const sized = (height: number) => ({ nativeEvent: { contentSize: { width: 300, height } } })
    await fireEvent(input, 'contentSizeChange', sized(60))
    expect(StyleSheet.flatten(input.props.style).height).toBe(60)
    await fireEvent.changeText(input, 'first\nsecond\nthird')
    expect(StyleSheet.flatten(input.props.style).height).toBeUndefined()
    await fireEvent(input, 'contentSizeChange', sized(96))
    expect(StyleSheet.flatten(input.props.style).height).toBe(96)
  })

  it('keeps the pinned height across a keystroke on Android, which reports sizes without a relayout', async () => {
    jest.replaceProperty(Platform, 'OS', 'android')
    function Composer() {
      const [value, setValue] = React.useState('first')
      return <ChatComposer {...makeProps()} value={value} onChangeText={setValue} />
    }
    await renderWithI18n(<Composer />)
    const input = screen.getByTestId('chat-message-input')
    await fireEvent(input, 'contentSizeChange', { nativeEvent: { contentSize: { width: 300, height: 60 } } })
    await fireEvent.changeText(input, 'first\nsecond')
    expect(StyleSheet.flatten(input.props.style).height).toBe(76)
  })

  it.each(['ios', 'android'] as const)('shrinks the cleared inline input on %s without remounting it', async (os) => {
    jest.replaceProperty(Platform, 'OS', os)
    function Composer() {
      const [value, setValue] = React.useState('A long message\n'.repeat(20))
      return <ChatComposer {...makeProps()} value={value} onChangeText={setValue} onSend={() => setValue('')} />
    }
    await renderWithI18n(<Composer />)
    const input = screen.getByTestId('chat-message-input')
    expect(StyleSheet.flatten(input.props.style).height).toBeUndefined()
    await fireEvent.press(screen.getByTestId('chat-send-button'))
    expect(screen.getByTestId('chat-message-input')).toBe(input)
    expect(input.props.value).toBe('')
    expect(StyleSheet.flatten(input.props.style).height).toBe(44)
    await fireEvent.changeText(input, 'Next message\n'.repeat(20))
    expect(StyleSheet.flatten(input.props.style).height).toBeUndefined()
  })

  beforeEach(() => {
    appStateListeners = []
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, cb) => {
      appStateListeners.push(cb as (s: string) => void)
      return { remove: jest.fn() } as ReturnType<typeof AppState.addEventListener>
    })
  })

  afterEach(async () => {
    mockKeyboardProgress.value = 0
    jest.restoreAllMocks()
    await i18n.changeLanguage('en')
  })

  it('caps the quote chip at 30% of the composer width', async () => {
    await renderComposer({ quote: 'a very long quoted line '.repeat(10), onClearQuote: jest.fn() })
    let node = screen.getByTestId('quote-chip').parent
    while (node && StyleSheet.flatten(node.props.style)?.maxWidth === undefined) node = node.parent
    expect(StyleSheet.flatten(node?.props.style).maxWidth).toBe('30%')
  })

  it('refocuses the input on return to foreground if it was focused when backgrounded', async () => {
    await renderComposer()
    const input = screen.getByTestId('chat-message-input')
    fireEvent(input, 'focus')

    // TextInput's jest mock shares one `focus` jest.fn() across every
    // instance (assigned onto the mock class prototype), so clear any calls
    // picked up during render/focus before asserting the foreground nudge.
    const focusSpy = TextInput.prototype.focus as jest.Mock
    focusSpy.mockClear()
    fireAppState('background')
    fireAppState('active')
    expect(focusSpy).toHaveBeenCalled()
  })

  // Decision D2: a composer sub-flow gives focus back; a separate task does not.
  it('takes focus back when a composer sub-flow closes', async () => {
    await renderComposer()
    fireEvent(screen.getByTestId('chat-message-input'), 'focus')
    lendComposerFocus('attach')
    const focusSpy = TextInput.prototype.focus as jest.Mock
    focusSpy.mockClear()

    returnComposerFocus('attach')
    expect(focusSpy).toHaveBeenCalledTimes(1)
  })

  it('leaves focus alone when a separate task closes', async () => {
    await renderComposer()
    fireEvent(screen.getByTestId('chat-message-input'), 'focus')
    lendComposerFocus('rename')
    const focusSpy = TextInput.prototype.focus as jest.Mock
    focusSpy.mockClear()

    returnComposerFocus('rename')
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('does not refocus while the composer is disabled', async () => {
    await renderComposer({ disabled: true })
    const focusSpy = TextInput.prototype.focus as jest.Mock
    focusSpy.mockClear()
    fireAppState('background')
    fireAppState('active')
    expect(focusSpy).not.toHaveBeenCalled()
  })

  it('does not refocus on return to foreground if the input was never focused', async () => {
    await renderComposer()
    const focusSpy = TextInput.prototype.focus as jest.Mock
    focusSpy.mockClear()
    fireAppState('background')
    fireAppState('active')
    expect(focusSpy).not.toHaveBeenCalled()
  })
  // The editor opens from a focused composer, so it mounts under an already-open
  // keyboard — the case RN's KeyboardAvoidingView had no metrics for.
  it('lifts the expanded editor by the keyboard height', async () => {
    mockKeyboardHeight.value = -300
    await renderComposer({ value: 'draft' })
    await pressComposerMenuItem('expand-input-button')
    const container = screen.getByTestId('expanded-composer-container')
    expect(StyleSheet.flatten(container.props.style).paddingBottom).toBe(300)
    mockKeyboardHeight.value = 0
  })

  // A native SafeAreaView inside the expand Modal reports a zero top inset on
  // iOS, so attachment chips sat under the notch. Pad from the app provider.
  it('keeps the expanded editor below the status bar', async () => {
    await renderComposer({ value: 'draft' })
    await pressComposerMenuItem('expand-input-button')
    const safeTop = screen.getByTestId('expanded-composer-safe-top')
    expect(StyleSheet.flatten(safeTop.props.style).paddingTop).toBe(59)
  })
  // The gap used to switch discretely on keyboard visibility, jumping 26 pt at
  // the start of every open and the end of every close while the lift animated.
  describe('bottom gap', () => {
    const padOf = () =>
      StyleSheet.flatten(screen.getByTestId('composer-input-area').props.style).paddingBottom

    it('clears the home indicator while the keyboard is away', async () => {
      mockKeyboardProgress.value = 0
      await renderComposer()
      expect(padOf()).toBe(34)
    })

    it('shrinks to a small gap once the keyboard is fully open', async () => {
      mockKeyboardProgress.value = 1
      await renderComposer()
      expect(padOf()).toBe(8)
    })

    it('moves with the keyboard rather than snapping', async () => {
      mockKeyboardProgress.value = 0.5
      await renderComposer()
      expect(padOf()).toBe(21)
    })
  })
  // The raw-keys row is handed in as an accessory so it shares the composer's
  // lift instead of sitting below it as a competing bottom surface.
  it('renders an accessory inside the composer', async () => {
    const { Text: RNText } = jest.requireActual('react-native')
    await renderComposer({ accessory: <RNText testID="composer-accessory">keys</RNText> })
    expect(screen.getByTestId('composer-accessory')).toBeTruthy()
  })

  it('renders the text input and forwards typing', async () => {
    const { props } = await renderComposer()
    const input = screen.getByTestId('chat-message-input')
    await fireEvent.changeText(input, 'hi')
    expect(props.onChangeText).toHaveBeenCalledWith('hi')
  })

  it('calls onSend when the send button is pressed with text present', async () => {
    const { props } = await renderComposer({ value: 'hello' })
    await fireEvent.press(screen.getByTestId('chat-send-button'))
    expect(props.onSend).toHaveBeenCalled()
  })

  it('extends the send and mic touch targets past their visible edge', async () => {
    await renderComposer({ value: 'hello', micGranted: true })
    expect(screen.getByTestId('chat-send-button').props.hitSlop).toBe(10)
    expect(StyleSheet.flatten(screen.getByTestId('chat-send-button').props.style).width).toBe(56)
    await renderComposer({ value: '', micGranted: true })
    expect(screen.getByTestId('chat-mic-button').props.hitSlop).toBe(10)
  })

  // Keyboard decision D1 (docs/audits/composer-keyboard/): sending is part of
  // composing, so the keyboard stays and the user can type the next message.
  it('keeps the keyboard up when a message is sent', async () => {
    const dismiss = jest.spyOn(Keyboard, 'dismiss')
    const { props } = await renderComposer({ value: 'hello' })
    await fireEvent.press(screen.getByTestId('chat-send-button'))
    expect(props.onSend).toHaveBeenCalled()
    expect(dismiss).not.toHaveBeenCalled()
  })

  describe('leaving the expanded editor', () => {
    async function openExpanded({
      focused,
      closeWith = 'expanded-send-button',
    }: {
      focused: boolean
      closeWith?: 'expanded-send-button' | 'minimize-input-button'
    }) {
      const rendered = await renderComposer({ value: 'draft' })
      await pressComposerMenuItem('expand-input-button')
      // The editor's input autofocuses, so it always starts focused; `focused:
      // false` is the user putting the keyboard away again before sending.
      await fireEvent(screen.getByTestId('message-input-expanded'), 'focus')
      if (!focused) await fireEvent(screen.getByTestId('message-input-expanded'), 'blur')
      // The jest Modal renders nothing once hidden, so keep the handler iOS
      // calls when the slide-out finishes.
      const onDismiss: () => void = screen.getByTestId('expanded-composer-modal').props.onDismiss
      // iOS blurs the editor's input during the slide-out, before onDismiss.
      const blurOnClose: () => void = screen.getByTestId('message-input-expanded').props.onBlur
      const focusSpy = TextInput.prototype.focus as jest.Mock
      focusSpy.mockClear()
      await fireEvent.press(screen.getByTestId(closeWith))
      return { ...rendered, onDismiss, blurOnClose, focusSpy }
    }

    it('hands focus to the inline input once the editor has closed (iOS)', async () => {
      const { props, onDismiss, blurOnClose, focusSpy } = await openExpanded({ focused: true })
      expect(props.onSend).toHaveBeenCalled()
      expect(screen.queryByTestId('message-input-expanded')).toBeNull()
      expect(focusSpy).not.toHaveBeenCalled()
      blurOnClose()
      onDismiss()
      expect(focusSpy).toHaveBeenCalledTimes(1)
    })

    it('hands focus to the inline input as soon as the editor closes (Android)', async () => {
      jest.replaceProperty(Platform, 'OS', 'android')
      const { focusSpy } = await openExpanded({ focused: true })
      expect(focusSpy).toHaveBeenCalledTimes(1)
    })

    it('does not summon the keyboard when the editor no longer had focus', async () => {
      const { onDismiss, focusSpy } = await openExpanded({ focused: false })
      onDismiss()
      expect(focusSpy).not.toHaveBeenCalled()
    })

    // Minimize is the same hand-off as send. Calling it while the editor was
    // still on screen reached nothing on device: the keyboard went away and the
    // inline input stayed unfocused.
    it('hands focus back after minimize only once the editor has closed (iOS)', async () => {
      const { props, onDismiss, blurOnClose, focusSpy } = await openExpanded({ focused: true, closeWith: 'minimize-input-button' })
      expect(props.onSend).not.toHaveBeenCalled()
      expect(focusSpy).not.toHaveBeenCalled()
      blurOnClose()
      onDismiss()
      expect(focusSpy).toHaveBeenCalledTimes(1)
    })

    it('hands focus back after minimize as soon as the editor closes (Android)', async () => {
      jest.replaceProperty(Platform, 'OS', 'android')
      const { focusSpy } = await openExpanded({ focused: true, closeWith: 'minimize-input-button' })
      expect(focusSpy).toHaveBeenCalledTimes(1)
    })

    // The hand-off goes through the focus machine, not a local ref: after the
    // editor closes the machine must believe the *inline* input is the one
    // typing, or the next sub-flow would hand focus back to an unmounted editor.
    it('leaves the machine pointing at the inline input', async () => {
      const { onDismiss, focusSpy } = await openExpanded({ focused: true })
      onDismiss()
      expect(focusSpy).toHaveBeenCalledTimes(1)

      lendComposerFocus('attach')
      focusSpy.mockClear()
      returnComposerFocus('attach')
      expect(focusSpy).toHaveBeenCalledTimes(1)
    })
  })

  it('calls onAttach when the attach button is pressed', async () => {
    const { props } = await renderComposer()
    await pressComposerMenuItem('chat-attach-button')
    expect(props.onAttach).toHaveBeenCalled()
  })

  it('shows the mic button and toggles it when no text and mic granted', async () => {
    const { props } = await renderComposer({ micGranted: true })
    await fireEvent.press(screen.getByTestId('chat-mic-button'))
    expect(props.onToggleMic).toHaveBeenCalled()
  })

  // Dictation owns the input while it listens (keyboard decision D4): a
  // transcript that overwrites the field must not look typeable, and Stop has to
  // stay reachable once the first words make hasContent true.
  describe('while dictating', () => {
    const listening = { listening: true, start: jest.fn(), stop: jest.fn() }

    it('offers stop rather than send, even with a transcript present', async () => {
      const { props } = await renderComposer({ value: 'dictated words', micGranted: true, voice: listening })
      expect(screen.queryByTestId('chat-send-button')).toBeNull()
      await fireEvent.press(screen.getByTestId('chat-mic-button'))
      expect(props.onToggleMic).toHaveBeenCalled()
    })

    it('makes the input read-only', async () => {
      await renderComposer({ value: 'dictated words', micGranted: true, voice: listening })
      expect(screen.getByTestId('chat-message-input').props.editable).toBe(false)
    })

    it('leaves the input editable once dictation stops', async () => {
      await renderComposer({ value: 'dictated words', micGranted: true })
      expect(screen.getByTestId('chat-message-input').props.editable).toBe(true)
      expect(screen.getByTestId('chat-send-button')).toBeTruthy()
    })
  })

  it('opens and closes the full-screen expand modal', async () => {
    await renderComposer({ value: 'draft' })
    expect(screen.queryByTestId('message-input-expanded')).toBeNull()
    await pressComposerMenuItem('expand-input-button')
    expect(screen.getByTestId('message-input-expanded')).toBeTruthy()
    await fireEvent.press(screen.getByTestId('minimize-input-button'))
    expect(screen.queryByTestId('message-input-expanded')).toBeNull()
  })

  it('disables controls when disabled (waking up)', async () => {
    const { props } = await renderComposer({ disabled: true, value: 'x' })
    await fireEvent.press(screen.getByTestId('chat-send-button'))
    expect(props.onSend).not.toHaveBeenCalled()
  })

  it('shows sendNotice text when set', async () => {
    await renderComposer({ sendNotice: 'That question isn\'t open anymore.' })
    expect(screen.getByText('That question isn\'t open anymore.')).toBeTruthy()
  })

  it('does not render a sendNotice element when null', async () => {
    await renderComposer({ sendNotice: null })
    expect(screen.queryByText('That question isn\'t open anymore.')).toBeNull()
  })

  describe('upload cancel', () => {
    it('turns the attach item into a cancel while uploading', async () => {
      const onCancelUpload = jest.fn()
      const { props } = await renderComposer({ isUploading: true, onCancelUpload })
      await pressComposerMenuItem('chat-attach-button')
      expect(onCancelUpload).toHaveBeenCalledTimes(1)
      expect(props.onAttach).not.toHaveBeenCalled()
    })

    it('keeps the attach item inert when no cancel is offered', async () => {
      const { props } = await renderComposer({ isUploading: true })
      await pressComposerMenuItem('chat-attach-button')
      expect(props.onAttach).not.toHaveBeenCalled()
    })
  })

  it('keeps attach and expand out of the inline row until the more menu opens', async () => {
    await renderComposer()
    expect(screen.queryByTestId('chat-attach-button')).toBeNull()
    expect(screen.queryByTestId('expand-input-button')).toBeNull()
    expect(screen.getByTestId('chat-more-button')).toBeTruthy()
  })

  describe('attachment preview', () => {
    const photo = {
      id: 'att-1',
      path: '/uploads/photo.jpg',
      originalName: 'photo.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 4,
      localUri: 'file:///tmp/photo.jpg',
    }
    const log = { ...photo, id: 'att-2', path: '/uploads/build.log', originalName: 'build.log', mimeType: 'text/plain' }

    it('opens the image preview when an image chip is tapped and closes it again', async () => {
      await renderComposer({ attachments: [photo] })
      expect(screen.queryByTestId('attachment-preview')).toBeNull()

      await fireEvent.press(screen.getByTestId('attachment-chip-att-1'))
      expect(screen.getByTestId('attachment-preview')).toBeTruthy()
      expect(screen.getByLabelText('photo.jpg').props.source).toEqual({ uri: 'file:///tmp/photo.jpg' })

      await fireEvent.press(screen.getByTestId('attachment-preview-close'))
      expect(screen.queryByTestId('attachment-preview')).toBeNull()
    })

    it('does not open a preview for a non-image attachment', async () => {
      await renderComposer({ attachments: [log] })
      expect(screen.getByTestId('attachment-chip-att-2').props.accessibilityState).toEqual(
        expect.objectContaining({ disabled: true }),
      )
      await fireEvent.press(screen.getByTestId('attachment-chip-att-2'))
      expect(screen.queryByTestId('attachment-preview')).toBeNull()
    })

    it('shows a thumbnail of the image in its chip and the generic icon for other files', async () => {
      await renderComposer({ attachments: [photo, log] })
      expect(screen.getByTestId('attachment-chip-thumb-att-1').props.source).toEqual({ uri: 'file:///tmp/photo.jpg' })
      expect(screen.queryByTestId('attachment-chip-thumb-att-2')).toBeNull()
    })

    it('falls back to the generic icon when the thumbnail cannot be decoded', async () => {
      await renderComposer({ attachments: [photo] })
      await fireEvent(screen.getByTestId('attachment-chip-thumb-att-1'), 'error')
      expect(screen.queryByTestId('attachment-chip-thumb-att-1')).toBeNull()
    })

    it('shows a position counter when several images are attached', async () => {
      await renderComposer({ attachments: [photo, { ...photo, id: 'att-3', originalName: 'second.png' }] })
      await fireEvent.press(screen.getByTestId('attachment-chip-att-3'))
      expect(screen.getByText('2 of 2')).toBeTruthy()
    })
  })

  it('keeps the attachment chip row at its natural height in the expanded editor', async () => {
    const photo = { id: 'a1', path: '/u/a.jpg', originalName: 'a.jpg', mimeType: 'image/jpeg', sizeBytes: 1, localUri: 'file:///a.jpg' }
    await renderComposer({ attachments: [photo] })
    await pressComposerMenuItem('expand-input-button')

    const rows = screen.getAllByTestId('attachment-chips')
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(StyleSheet.flatten(row.props.style)).toEqual(expect.objectContaining({ flexGrow: 0, flexShrink: 0 }))
    }
  })

  it('mirrors the send plane, follows locale writing direction, and pins iOS chrome LTR', async () => {
    function isMirrored(element: { props: { style?: ViewStyle | ViewStyle[] } }): boolean {
      const style = StyleSheet.flatten(element.props.style)
      const transform = style?.transform
      if (!Array.isArray(transform)) return false
      return transform.some((entry) => 'scaleX' in entry && entry.scaleX === -1)
    }

    await renderComposer({ value: 'hello' })
    const ltrPlane = screen.getByTestId('phosphor-react-native-paper-plane-right-undefined')
    expect(isMirrored(ltrPlane)).toBe(false)
    expect(StyleSheet.flatten(screen.getByTestId('chat-message-input').props.style)).toEqual(
      expect.objectContaining({ direction: 'ltr', writingDirection: 'ltr', textAlign: 'auto' }),
    )

    await cleanup()
    await i18n.changeLanguage('he')
    await renderComposer({ value: 'שלום' })
    const rtlPlane = screen.getByTestId('phosphor-react-native-paper-plane-right-undefined')
    expect(isMirrored(rtlPlane)).toBe(true)
    expect(StyleSheet.flatten(screen.getByTestId('chat-message-input').props.style)).toEqual(
      expect.objectContaining({ direction: 'rtl', writingDirection: 'rtl', textAlign: 'auto' }),
    )
    expect(StyleSheet.flatten(screen.getByTestId('chat-send-button').parent?.props.style)).toEqual(
      expect.objectContaining({ direction: 'ltr', flexDirection: 'row' }),
    )
  })

  describe('web Enter to send', () => {
    function pressKey(nativeEvent: { key: string; shiftKey?: boolean; isComposing?: boolean }) {
      const preventDefault = jest.fn()
      fireEvent(screen.getByTestId('chat-message-input'), 'keyPress', { nativeEvent, preventDefault })
      return preventDefault
    }

    it('sends on Enter and keeps the newline out of the draft', async () => {
      jest.replaceProperty(Platform, 'OS', 'web')
      const { props } = await renderComposer({ value: 'hello' })
      const preventDefault = pressKey({ key: 'Enter' })
      expect(props.onSend).toHaveBeenCalledTimes(1)
      expect(preventDefault).toHaveBeenCalled()
    })

    it('leaves Shift+Enter to insert a newline', async () => {
      jest.replaceProperty(Platform, 'OS', 'web')
      const { props } = await renderComposer({ value: 'hello' })
      const preventDefault = pressKey({ key: 'Enter', shiftKey: true })
      expect(props.onSend).not.toHaveBeenCalled()
      expect(preventDefault).not.toHaveBeenCalled()
    })

    it('does not send while an IME composition is open', async () => {
      jest.replaceProperty(Platform, 'OS', 'web')
      const { props } = await renderComposer({ value: 'こんにちは' })
      pressKey({ key: 'Enter', isComposing: true })
      expect(props.onSend).not.toHaveBeenCalled()
    })

    it('swallows Enter without sending when there is nothing to send', async () => {
      jest.replaceProperty(Platform, 'OS', 'web')
      const { props } = await renderComposer({ value: '   ', sendDisabled: false })
      const preventDefault = pressKey({ key: 'Enter' })
      expect(props.onSend).not.toHaveBeenCalled()
      expect(preventDefault).toHaveBeenCalled()
    })

    it('does not send on Enter when sending is disabled', async () => {
      jest.replaceProperty(Platform, 'OS', 'web')
      const { props } = await renderComposer({ value: 'hello', sendDisabled: true })
      pressKey({ key: 'Enter' })
      expect(props.onSend).not.toHaveBeenCalled()
    })

    it('locks the input and the send button while a send is pending', async () => {
      jest.replaceProperty(Platform, 'OS', 'ios')
      const { props } = await renderComposer({ value: 'hello', sending: true })
      expect(screen.getByTestId('chat-message-input').props.editable).toBe(false)
      fireEvent.press(screen.getByTestId('chat-send-button'))
      expect(props.onSend).not.toHaveBeenCalled()
    })

    it('leaves the input editable when no send is pending', async () => {
      jest.replaceProperty(Platform, 'OS', 'ios')
      await renderComposer({ value: 'hello' })
      expect(screen.getByTestId('chat-message-input').props.editable).toBe(true)
    })

    it('keeps Enter as a newline on iOS', async () => {
      jest.replaceProperty(Platform, 'OS', 'ios')
      const { props } = await renderComposer({ value: 'hello' })
      const preventDefault = pressKey({ key: 'Enter' })
      expect(props.onSend).not.toHaveBeenCalled()
      expect(preventDefault).not.toHaveBeenCalled()
    })
  })
})

describe('ChatComposer notice action', () => {
  it('shows the action under a notice and fires it', async () => {
    const onPress = jest.fn()
    await renderComposer({ sendNotice: 'Finish it in the terminal.', sendNoticeAction: { label: 'Open terminal', onPress } })
    expect(screen.getByText('Finish it in the terminal.')).toBeTruthy()
    await fireEvent.press(screen.getByTestId('send-notice-action'))
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('hides the action when there is no notice', async () => {
    await renderComposer({ sendNotice: null, sendNoticeAction: { label: 'Open terminal', onPress: jest.fn() } })
    expect(screen.queryByTestId('send-notice-action')).toBeNull()
  })
})
