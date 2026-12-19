import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { AttemptCard } from './AttemptCard'

const meta: Meta<typeof AttemptCard> = {
  title: 'conversation/AttemptCard',
  component: AttemptCard,
  args: { label: 'Development', onPress: () => {} },
}

export default meta
type Story = StoryObj<typeof AttemptCard>

export const Running: Story = {
  args: { attempt: { step: 'dev', attempt: 1, status: 'running' } },
}

export const SentBack: Story = {
  args: {
    attempt: { step: 'dev', attempt: 2, status: 'done', sentBackBy: 'review', notes: 'The header is too big on small phones.' },
    sentBackBy: 'Code review',
  },
}

export const ChangesRequested: Story = {
  args: { label: 'Code review', attempt: { step: 'review', attempt: 1, status: 'done', approved: false } },
}

/** A decision has no output to open. */
export const Decision: Story = {
  args: { label: 'Approve the spec', attempt: { step: 'approve', attempt: 1, status: 'done' }, onPress: undefined },
}

export const Failed: Story = {
  args: { attempt: { step: 'dev', attempt: 3, status: 'failed' } },
}
