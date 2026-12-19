import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { RunStepStrip } from './RunStepStrip'

const meta: Meta<typeof RunStepStrip> = {
  title: 'conversation/RunStepStrip',
  component: RunStepStrip,
}

export default meta
type Story = StoryObj<typeof RunStepStrip>

export const Reworking: Story = {
  args: {
    run: {
      turnId: 't1',
      stale: false,
      flow: { name: 'build-feature' },
      steps: [
        { id: 'spec', kind: 'agent', label: 'Spec' },
        { id: 'approve-spec', kind: 'decision', label: 'Approve the spec' },
        { id: 'dev', kind: 'agent', label: 'Development' },
        { id: 'review', kind: 'check', label: 'Code review' },
        { id: 'verify', kind: 'check' },
      ],
      attempts: [
        { step: 'spec', attempt: 1, status: 'done' },
        { step: 'approve-spec', attempt: 1, status: 'done' },
        { step: 'dev', attempt: 1, status: 'done' },
        { step: 'review', attempt: 1, status: 'done', approved: false },
        { step: 'dev', attempt: 2, status: 'running', sentBackBy: 'review' },
      ],
      overruled: [],
    },
  },
}
