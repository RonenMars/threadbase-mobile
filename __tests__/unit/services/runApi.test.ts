/**
 * The multi-agent run routes, driven through a mocked fetch so the real
 * request() path runs. The 404 cases are the degrade contract: a streamer that
 * predates runs must read as "no run", never as a broken screen.
 */
import { cancelRun, getAttemptOutput, getFlows, getRunState } from '@/services/api-client'
import { useServersStore } from '@/stores/servers'

const fetchMock = jest.fn()

function respond(status: number, body: object) {
  fetchMock.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  })
}

function lastRequest() {
  const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1]
  return { url, method: init?.method ?? 'GET' }
}

beforeEach(() => {
  fetchMock.mockReset()
  global.fetch = fetchMock
  useServersStore.setState({
    servers: {
      srv1: {
        id: 'srv1',
        url: 'http://localhost:8766',
        apiKey: 'tb_test',
        isConnected: true,
        serverInfo: null,
        connectionError: null,
      } as never,
    },
    activeServerIds: ['srv1'],
    displayedServerIds: ['srv1'],
    isLoading: false,
  })
})

describe('getFlows', () => {
  it('returns the flows of the catalogue', async () => {
    const flows = [{ name: 'default', description: 'Work, then review', steps: [{ id: 'work' }] }]
    respond(200, { flows, roles: [{ name: 'worker', mayAsk: true }] })

    await expect(getFlows('srv1')).resolves.toEqual(flows)
    expect(lastRequest().url).toBe('http://localhost:8766/api/flows')
  })

  it('surfaces an unreadable catalogue, so the picker can say so', async () => {
    respond(503, { error: 'x', code: 'FLOWS_UNAVAILABLE' })

    await expect(getFlows('srv1')).rejects.toMatchObject({ code: 'FLOWS_UNAVAILABLE' })
  })
})

describe('getRunState', () => {
  it('unwraps the run', async () => {
    const run = { turnId: 't1', stale: false, flow: { name: 'default' }, steps: [], attempts: [], overruled: [] }
    respond(200, { run })

    await expect(getRunState('srv1', 'sess 1')).resolves.toEqual(run)
    expect(lastRequest().url).toBe('http://localhost:8766/api/sessions/sess%201/run')
  })

  it('reads a session without a run as null', async () => {
    respond(200, { run: null })
    await expect(getRunState('srv1', 's1')).resolves.toBeNull()
  })

  it('reads a server without the route as null', async () => {
    respond(404, { error: 'not found' })
    await expect(getRunState('srv1', 's1')).resolves.toBeNull()
  })

  it('does not swallow a failed read', async () => {
    respond(503, { error: 'x', code: 'TEMPORAL_UNAVAILABLE' })
    await expect(getRunState('srv1', 's1')).rejects.toMatchObject({ code: 'TEMPORAL_UNAVAILABLE' })
  })
})

describe('getAttemptOutput', () => {
  it('reads one attempt of one step', async () => {
    respond(200, { turnId: 't1', step: 'dev', attempt: 2, output: 'weaver output 3' })

    await expect(getAttemptOutput('srv1', 's1', 'dev', 2)).resolves.toEqual({
      turnId: 't1',
      step: 'dev',
      attempt: 2,
      output: 'weaver output 3',
    })
    expect(lastRequest().url).toBe('http://localhost:8766/api/sessions/s1/run/attempts/dev/2')
  })
})

describe('cancelRun', () => {
  // `/stop` ends the whole session on a multi-agent streamer; only `/cancel` ends the run.
  it('posts to /cancel, never to /stop', async () => {
    respond(200, { ok: true })

    await cancelRun('srv1', 's1')

    expect(lastRequest()).toEqual({ url: 'http://localhost:8766/api/sessions/s1/cancel', method: 'POST' })
  })

  it('keeps the reason of a refused stop', async () => {
    respond(503, { error: 'x', code: 'TEMPORAL_UNAVAILABLE' })

    await expect(cancelRun('srv1', 's1')).rejects.toMatchObject({ code: 'TEMPORAL_UNAVAILABLE' })
  })
})
