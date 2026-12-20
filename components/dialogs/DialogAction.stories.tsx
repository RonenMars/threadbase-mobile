import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { fn } from 'storybook/test'
import { DialogAction } from './DialogAction'

export default {
  title: 'dialogs/DialogAction',
  component: DialogAction,
  args: { label: 'Continue', onPress: fn() },
} satisfies Meta<typeof DialogAction>

type Story = StoryObj<typeof DialogAction>
export const Primary: Story = {}
export const Destructive: Story = { args: { label: 'Discard', variant: 'destructive' } }
export const Cancel: Story = { args: { label: 'Cancel', variant: 'secondary' } }
