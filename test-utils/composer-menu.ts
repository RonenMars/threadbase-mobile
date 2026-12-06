import { View } from 'react-native'
import { act, fireEvent, screen } from '@testing-library/react-native'

interface Measurable {
  measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void
}

// Opens the composer's more-menu and presses an item. Jest's measureInWindow never
// calls back, so it is stubbed on the mocked View to place the trigger. iOS runs
// the item from the menu Modal's onDismiss, which jest never fires, and the Modal
// renders nothing once closed, so the handler is read before the press.
export async function pressComposerMenuItem(itemTestID: 'chat-attach-button' | 'expand-input-button') {
  const measurable: Measurable = View.prototype
  const measure = jest.spyOn(measurable, 'measureInWindow').mockImplementation((cb) => cb(0, 600, 44, 44))
  try {
    await fireEvent.press(screen.getByTestId('chat-more-button'))
  } finally {
    measure.mockRestore()
  }
  const onDismiss: () => void = screen.getByTestId('chat-more-button-modal').props.onDismiss
  await fireEvent.press(screen.getByTestId(itemTestID))
  await act(async () => onDismiss())
}
