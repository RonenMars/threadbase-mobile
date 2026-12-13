import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { View } from 'react-native'
import { OnboardingNavigator } from './OnboardingNavigator.web'
import { colors } from './theme'

// The language menu switches the copy in place, and "Yes" leads to the connect step.
const meta: Meta<typeof OnboardingNavigator> = {
  title: 'onboarding/OnboardingNavigator.web',
  component: OnboardingNavigator,
  decorators: [
    (Story) => (
      <View style={{ flex: 1, minHeight: 700, backgroundColor: colors.ink1 }}>
        <Story />
      </View>
    ),
  ],
  args: { onDone: () => undefined },
}

export default meta
type Story = StoryObj<typeof OnboardingNavigator>

export const FirstVisit: Story = {}

export const Review: Story = { args: { mode: 'review' } }
