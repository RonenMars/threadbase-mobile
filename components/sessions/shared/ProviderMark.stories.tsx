import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { View } from 'react-native'
import { ProviderMark } from './ProviderMark'

const meta: Meta<typeof ProviderMark> = {
  title: 'sessions/ProviderMark',
  component: ProviderMark,
  decorators: [
    (Story) => (
      <View style={{ padding: 16 }}>
        <Story />
      </View>
    ),
  ],
}

export default meta
type Story = StoryObj<typeof ProviderMark>

export const Claude: Story = {
  args: { provider: 'claude-code' },
}

export const Codex: Story = {
  args: { provider: 'codex-cli' },
}

export const Cursor: Story = {
  args: { provider: 'cursor' },
}

export const ClaudeColor: Story = {
  args: { provider: 'claude-code', variant: 'color' },
}

export const CodexColor: Story = {
  args: { provider: 'codex-cli', variant: 'color' },
}

export const CursorColor: Story = {
  args: { provider: 'cursor', variant: 'color' },
}

export const Copilot: Story = { args: { provider: 'copilot' } }
export const CopilotColor: Story = { args: { provider: 'copilot', variant: 'color' } }
export const Grok: Story = { args: { provider: 'grok-build' } }
export const GrokColor: Story = { args: { provider: 'grok-build', variant: 'color' } }
