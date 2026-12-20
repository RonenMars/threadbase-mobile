import { useId } from 'react'
import { Button, View } from 'react-native'
import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import { useDialog } from '@/hooks/useDialog'
import { ScreenDialogScope, screenDialogScope } from './ScreenDialogScope'

export default {
  title: 'dialogs/ScreenDialogScope',
  component: ScreenDialogScope,
} satisfies Meta<typeof ScreenDialogScope>

export const SheetRoutePrompt: StoryObj<typeof ScreenDialogScope> = {
  render: function Example() {
    const scope = useId()
    const dialog = useDialog(undefined, screenDialogScope(scope))
    return (
      <ScreenDialogScope scope={scope}>
        <View style={{ flex: 1, justifyContent: 'center' }}>
          <Button
            title="Create folder"
            onPress={() => { void dialog.alert({ title: "Couldn't create folder", message: 'Permission denied' }) }}
          />
        </View>
      </ScreenDialogScope>
    )
  },
}
