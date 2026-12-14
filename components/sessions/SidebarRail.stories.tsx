import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { View } from 'react-native'
import { SidebarRail } from './SidebarRail'

const noop = () => {}

const meta: Meta<typeof SidebarRail> = {
  title: 'sessions/SidebarRail',
  component: SidebarRail,
  args: {
    activeView: 'now',
    needsYouCount: 0,
    onExpand: noop,
    onSelectView: noop,
    onSearch: noop,
    onNewSession: noop,
    onSettings: noop,
  },
  decorators: [
    (Story) => (
      <View style={{ width: 56, height: 600 }}>
        <Story />
      </View>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof SidebarRail>

export const Default: Story = {}

export const NeedsYou: Story = { args: { needsYouCount: 3, activeView: 'projects' } }
