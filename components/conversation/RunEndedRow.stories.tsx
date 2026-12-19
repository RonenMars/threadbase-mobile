import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { RunEndedRow } from './RunEndedRow'

const meta: Meta<typeof RunEndedRow> = {
  title: 'conversation/RunEndedRow',
  component: RunEndedRow,
  args: { onRerun: () => {} },
}

export default meta
type Story = StoryObj<typeof RunEndedRow>

export const Finished: Story = { args: { ending: 'finished', overruled: ['Code review', 'Tests'] } }

export const Stopped: Story = { args: { ending: 'stopped', continueFrom: 'Development' } }

export const StoppedAtFirstStep: Story = { args: { ending: 'stopped' } }

export const Failed: Story = {
  args: { ending: 'failed', failedStep: 'Code review', reason: 'The reviewer did not answer.', continueFrom: 'Code review' },
}
