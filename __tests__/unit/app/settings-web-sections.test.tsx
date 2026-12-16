/**
 * The web app has no push and no biometric lock, so Settings must not offer them.
 */
import React from 'react'
import { Platform, StyleSheet } from 'react-native'
import { render } from '@testing-library/react-native'
import SettingsScreen from '@/app/settings'
import WebNotificationHealth from '@/app/notification-health.web'

describe('settings the web app cannot honour', () => {
  let platform: jest.ReplaceProperty<typeof Platform.OS> | undefined
  afterEach(() => platform?.restore())

  it.each([
    ['web', false],
    ['ios', true],
  ] as const)('on %s, push and the biometric lock are offered: %s', async (os, offered) => {
    platform = jest.replaceProperty(Platform, 'OS', os)
    const screen = await render(<SettingsScreen />)

    for (const id of [
      'settings-send-test-notification',
      'settings-notification-health-row',
      'settings-biometric-lock-toggle',
      'settings-permission-notifications',
    ]) {
      expect([id, screen.queryByTestId(id) !== null]).toEqual([id, offered])
    }
    // The section headers go with their content.
    expect(screen.queryAllByText('Notifications').length > 0).toBe(offered)
    expect(screen.queryAllByText('Privacy').length > 0).toBe(offered)

    const divider = (id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style).borderBottomWidth
    expect(divider('settings-permission-camera')).toBeGreaterThan(0)
    expect(divider('settings-permission-microphone')).toBeGreaterThan(0)
    expect(divider('settings-permission-photos') === 0).toBe(!offered)
  })

  it('sends the notification health address to Settings', () => {
    expect(WebNotificationHealth().props.href).toBe('/settings')
  })
})
