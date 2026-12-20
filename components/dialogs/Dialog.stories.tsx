import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { fn } from 'storybook/test'
import { Dialog } from './Dialog'

export default {
  title: 'dialogs/Dialog',
  component: Dialog,
  args: { visible: true, onRequestClose: fn() },
} satisfies Meta<typeof Dialog>

type Story = StoryObj<typeof Dialog>

export const Discard: Story = {
  args: {
    title: 'Discard changes?',
    message: 'Your changes to this server will be lost.',
    actions: [
      { label: 'Keep editing', variant: 'secondary', onPress: fn() },
      { label: 'Discard', variant: 'destructive', onPress: fn() },
    ],
  },
}

export const Attach: Story = {
  args: {
    title: 'Attach',
    stacked: true,
    actions: [
      { label: 'Take photo', onPress: fn() },
      { label: 'Choose from gallery', onPress: fn() },
      { label: 'Choose files', onPress: fn() },
      { label: 'Cancel', variant: 'secondary', onPress: fn() },
    ],
  },
}
