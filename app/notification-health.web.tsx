import { Redirect } from 'expo-router'

/** The web app has no push, so there is no health to show. */
export default function NotificationHealthScreen() {
  return <Redirect href="/settings" />
}
