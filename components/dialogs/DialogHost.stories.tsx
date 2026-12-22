import { useState } from 'react'
import { Button, Text } from 'react-native'
import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { useDialog } from '@/hooks/useDialog'
import { DialogHost } from './DialogHost'

export default {
  title: 'dialogs/DialogHost',
  component: DialogHost,
} satisfies Meta<typeof DialogHost>

export const Confirm: StoryObj<typeof DialogHost> = {
  render: function Example() {
    const dialog = useDialog()
    const [result, setResult] = useState('')
    return (
      <>
        <Button title="Ask for confirmation" onPress={async () => {
          const ok = await dialog.confirm({ title: 'Discard changes?', destructive: true })
          setResult(ok ? 'Confirmed' : 'Canceled')
        }} />
        <Text>{result}</Text>
        <DialogHost />
      </>
    )
  },
}
