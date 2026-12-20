import React from 'react'
import { fireEvent, waitFor } from '@testing-library/react-native'
import * as deviceKey from '@/services/e2ee/device-key'
import { ServerEncryptionSection } from '@/components/servers/ServerEncryptionSection'
import { useServersStore } from '@/stores/servers'
import { renderWithI18n } from '@/test-utils/render'
import { answerDialog, currentDialog, mountRootDialogScope } from '@/test-utils/dialogs'
import type { ServerConfig } from '@/types/api'
import vectors from '@/__tests__/fixtures/noise-ikpsk1-vectors.json'

function toBase64Url(base64: string): string {
  return base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

const SERVER_ID = 'srv_test1'

function seedServer(overrides: Partial<ServerConfig> = {}) {
  const server: ServerConfig = {
    id: SERVER_ID,
    url: 'http://192.168.1.10:7070',
    label: 'Studio Mac',
    apiKey: 'key-abc',
    isConnected: true,
    serverInfo: null,
    connectionError: null,
    ...overrides,
  }
  useServersStore.setState({
    servers: { [server.id]: server },
    activeServerIds: [server.id],
    displayedServerIds: [server.id],
    isLoading: false,
  })
  return server
}

beforeEach(() => {
  useServersStore.setState({
    servers: {},
    activeServerIds: [],
    displayedServerIds: [],
    isLoading: false,
    cacheAlert: {},
    setRequireEncryption: jest.fn(),
  })
  jest.restoreAllMocks()
})

describe('ServerEncryptionSection', () => {
  mountRootDialogScope()

  it('warns, in yellow, where this browser keeps a wrapped key for the server', async () => {
    seedServer()
    const probe = jest.spyOn(deviceKey, 'isDeviceStaticKeyWrapped').mockResolvedValue(true)
    const { findByTestId } = await renderWithI18n(<ServerEncryptionSection serverId={SERVER_ID} />)
    expect(await findByTestId('wrapped-key-warning')).toBeTruthy()
    expect(probe).toHaveBeenCalledWith(SERVER_ID)
  })

  it('shows no key warning where the key is stored directly', async () => {
    seedServer()
    const probe = jest.spyOn(deviceKey, 'isDeviceStaticKeyWrapped').mockResolvedValue(false)
    const { queryByTestId } = await renderWithI18n(<ServerEncryptionSection serverId={SERVER_ID} />)
    await waitFor(() => expect(probe).toHaveBeenCalled())
    expect(queryByTestId('wrapped-key-warning')).toBeNull()
  })

  it('asks for the pin as a demand rather than describing a state', async () => {
    seedServer()
    const { getByText } = await renderWithI18n(<ServerEncryptionSection serverId={SERVER_ID} />)
    expect(getByText('Require encryption for this server')).toBeTruthy()
  })

  it('sets the pin immediately, with no confirmation', async () => {
    // Turning it on only ever removes a way to be downgraded, so there is
    // nothing to warn about — and a prompt here would train the user to dismiss
    // the one that matters.
    seedServer({ requireEncryption: false })
    const { getByTestId } = await renderWithI18n(<ServerEncryptionSection serverId={SERVER_ID} />)

    await fireEvent(getByTestId('server-require-encryption'), 'valueChange', true)

    expect(useServersStore.getState().setRequireEncryption).toHaveBeenCalledWith(SERVER_ID, true)
    expect(currentDialog()).toBeUndefined()
  })

  it('does not clear the pin until a confirmation naming the loss is accepted', async () => {
    seedServer({ requireEncryption: true })
    const { getByTestId } = await renderWithI18n(<ServerEncryptionSection serverId={SERVER_ID} />)

    await fireEvent(getByTestId('server-require-encryption'), 'valueChange', false)
    expect(useServersStore.getState().setRequireEncryption).not.toHaveBeenCalled()

    const message = currentDialog()?.message
    expect(message).toContain('Studio Mac')
    expect(message).toContain('plaintext')
    expect(currentDialog()?.actions.find((a) => a.id === 'confirm')?.variant).toBe('destructive')

    // Positive control: the assertion above would also pass if the switch were
    // wired to nothing.
    await answerDialog('confirm')
    expect(useServersStore.getState().setRequireEncryption).toHaveBeenCalledWith(SERVER_ID, false)
  })

  it('leaves the pin set when the confirmation is cancelled', async () => {
    seedServer({ requireEncryption: true })
    const { getByTestId } = await renderWithI18n(<ServerEncryptionSection serverId={SERVER_ID} />)

    await fireEvent(getByTestId('server-require-encryption'), 'valueChange', false)
    await answerDialog('cancel')
    await fireEvent(getByTestId('server-require-encryption'), 'valueChange', false)
    await answerDialog(null)

    expect(useServersStore.getState().setRequireEncryption).not.toHaveBeenCalled()
  })

  it('does not clear the pin of a server that was re-paired while asking', async () => {
    const server = seedServer({ requireEncryption: true })
    const { getByTestId } = await renderWithI18n(<ServerEncryptionSection serverId={SERVER_ID} />)

    await fireEvent(getByTestId('server-require-encryption'), 'valueChange', false)
    const pending = currentDialog()
    useServersStore.setState({ servers: { [SERVER_ID]: { ...server, apiKey: 'rotated' } } })
    if (pending) await answerDialog('confirm')

    expect(useServersStore.getState().setRequireEncryption).not.toHaveBeenCalled()
  })

  it('shows the identity fingerprint when the server was paired with a public key', async () => {
    const spk = toBase64Url(vectors.keys.serverStaticPublic)
    seedServer({ serverPublicKey: spk })
    const { getByTestId, queryByTestId, findByTestId } = await renderWithI18n(
      <ServerEncryptionSection serverId={SERVER_ID} />,
    )
    expect(getByTestId('identity-fingerprint')).toHaveTextContent(
      vectors.fingerprintOfServerStaticPublic,
      { exact: false },
    )
    expect(queryByTestId('identity-how-to-check-steps')).toBeNull()
    await fireEvent.press(getByTestId('identity-how-to-check'))
    expect(await findByTestId('identity-how-to-check-steps')).toBeTruthy()
  })

  it('shows the no-identity copy when the server was added without a public key', async () => {
    seedServer()
    const { queryByTestId, getByTestId, getByText } = await renderWithI18n(
      <ServerEncryptionSection serverId={SERVER_ID} />,
    )
    expect(queryByTestId('identity-fingerprint')).toBeNull()
    expect(getByTestId('server-no-identity')).toBeTruthy()
    expect(getByText('No identity to verify')).toBeTruthy()
    expect(
      getByText(
        "This link doesn't include an identity code, so you can't check which computer it belongs to. Anything you send will be readable by anything between this device and the server.",
      ),
    ).toBeTruthy()
    expect(getByTestId('server-require-encryption')).toBeTruthy()
  })
})
