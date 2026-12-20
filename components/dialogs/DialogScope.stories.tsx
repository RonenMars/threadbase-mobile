import { useId, useState } from 'react'
import { Button, View } from 'react-native'
import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { useDialog } from '@/hooks/useDialog'
import { DialogScope } from './DialogScope'

export default {
  title: 'dialogs/DialogScope',
  component: DialogScope,
} satisfies Meta<typeof DialogScope>

function Editor({ close }: { close: () => void }) {
  const dialog = useDialog()
  return (
    <View style={{ flex: 1, justifyContent: 'center' }}>
      <Button title="Leave editor" onPress={async () => {
        if (await dialog.confirm({ title: 'Discard edits?', destructive: true })) close()
      }} />
    </View>
  )
}

export const EditorPrompt: StoryObj<typeof DialogScope> = {
  render: function Example() {
    const scope = useId()
    const [open, setOpen] = useState(false)
    return (
      <>
        <Button title="Open editor" onPress={() => setOpen(true)} />
        <DialogScope scope={scope} visible={open} onRequestClose={() => setOpen(false)}>
          <Editor close={() => setOpen(false)} />
        </DialogScope>
      </>
    )
  },
}
