import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { View } from 'react-native'
import { LiveScreenView } from './LiveScreenView'

const meta: Meta<typeof LiveScreenView> = {
  title: 'live/LiveScreenView',
  component: LiveScreenView,
  decorators: [(Story) => <View style={{ padding: 16, height: 320 }}><Story /></View>],
  args: {
    lines: [
      '● Read(src/server.ts)',
      '  ⎿  Read 120 lines',
      '',
      '● The handler validates the body before the lease check.',
      '',
      '╭──────────────────────────────────────────────╮',
      '│ > Review the current diff                    │',
      '╰──────────────────────────────────────────────╯',
    ],
  },
}

export default meta
type Story = StoryObj<typeof LiveScreenView>

export const Composer: Story = {}

export const Truncated: Story = { args: { truncated: true } }
