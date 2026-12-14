import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { View } from 'react-native'
import { DockedSidebar } from './DockedSidebar'

const meta: Meta<typeof DockedSidebar> = {
  title: 'sessions/DockedSidebar',
  component: DockedSidebar,
  decorators: [
    (Story) => (
      <View style={{ flexDirection: 'row', height: 600 }}>
        <Story />
      </View>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof DockedSidebar>

export const Default: Story = { args: { children: <View style={{ flex: 1 }} /> } }
