import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { StartApprovalCard } from './StartApprovalCard'

const meta: Meta<typeof StartApprovalCard> = {
  title: 'sessions/now/StartApprovalCard',
  component: StartApprovalCard,
  args: {
    paired: true,
    serverLabel: 'Laptop',
    request: {
      requestId: 'example',
      status: 'awaiting_approval',
      projectPath: '/workspace/demo',
      message: 'Review the proposed release.',
      expiresAt: Date.now() + 1800000,
      flow: { name: 'review' },
      definition: { name: 'review', steps: [
        { id: 'first', kind: 'agent', label: 'Read the changes', role: 'reviewer', instructions: 'List the changes and verify the release notes.' },
        { id: 'second', kind: 'decision', label: 'Publish?' },
      ] },
    },
    onAnswer: async () => {},
  },
}
export default meta
type Story = StoryObj<typeof StartApprovalCard>
export const Paired: Story = {}
export const SharedKey: Story = { args: { paired: false } }
