import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { HideKeyboardButton } from './HideKeyboardButton'

const meta: Meta<typeof HideKeyboardButton> = {
  title: 'conversation/HideKeyboardButton',
  component: HideKeyboardButton,
}

export default meta
type Story = StoryObj<typeof HideKeyboardButton>

export const Default: Story = {}
