import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { InfoModal } from './InfoModal'

const meta = {
  title: 'Shared/InfoModal',
  component: InfoModal,
  args: {
    visible: true,
    onClose: () => {},
    title: 'Session Info',
    fields: [
      { label: 'Project name', value: 'storefront' },
      { label: 'Status', value: 'running' },
    ],
  },
} satisfies Meta<typeof InfoModal>

export default meta

export const Default: StoryObj<typeof meta> = {}
