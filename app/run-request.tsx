import { ScrollView } from 'react-native'
import { useLocalSearchParams } from 'expo-router'
import { StartApprovals } from '@/components/sessions/now/StartApprovalCard'

export default function RunRequestScreen() {
  const { id, server } = useLocalSearchParams<{ id: string; server?: string }>()
  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic">
      <StartApprovals requestId={id} serverId={server} />
    </ScrollView>
  )
}
