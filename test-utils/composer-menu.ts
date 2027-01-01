import { View } from 'react-native'
import { fireEvent, screen } from '@testing-library/react-native'

interface Measurable {
  measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void
}

// Jest's measureInWindow never calls back, so it is stubbed on the mocked View to
// place the trigger.
export async function openComposerMenu() {
  const measurable: Measurable = View.prototype
  const measure = jest.spyOn(measurable, 'measureInWindow').mockImplementation((cb) => cb(0, 600, 44, 44))
  try {
    await fireEvent.press(screen.getByTestId('chat-more-button'))
  } finally {
    measure.mockRestore()
  }
}

export async function pressComposerMenuItem(
  itemTestID: 'chat-attach-button' | 'expand-input-button' | 'hide-keyboard-item',
) {
  await openComposerMenu()
  await fireEvent.press(screen.getByTestId(itemTestID))
}
