import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { View } from 'react-native'
import { LIVE_KEYS } from '@/lib/liveControl'
import { LiveControlBar } from './LiveControlBar'

const meta: Meta<typeof LiveControlBar> = {
  title: 'live/LiveControlBar',
  component: LiveControlBar,
  decorators: [(Story) => <View style={{ padding: 16 }}><Story /></View>],
  args: { keys: [...LIVE_KEYS], onSendText: async () => true, onKey: () => {} },
}

export default meta
type Story = StoryObj<typeof LiveControlBar>

export const AllKeys: Story = {}

export const Sending: Story = { args: { busy: true } }

export const NoEnter: Story = { args: { keys: ['escape', 'up', 'down'] } }
