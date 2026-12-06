// Maestro runScript — broadcasts one agent_output frame to session-multi-agent.
// STAGE defaults to 'done', the only stage the app renders as the reply.
// runScript http.request is host-side; rewrite the emulator alias.
/* global E2E_MOCK_SERVER_URL, CONTENT, STAGE, TURN_ID */
const mockUrl = String(
  typeof E2E_MOCK_SERVER_URL === 'string' && E2E_MOCK_SERVER_URL.length > 0
    ? E2E_MOCK_SERVER_URL
    : 'http://localhost:7071',
)
  .replace(/\/$/, '')
  .replace('10.0.2.2', '127.0.0.1')
const response = http.request(`${mockUrl}/__test__/agent-output`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer mock-key-123' },
  body: JSON.stringify({
    sessionId: 'session-multi-agent',
    turnId: TURN_ID,
    stage: STAGE,
    role: STAGE === 'done' ? 'signoff' : 'worker',
    content: CONTENT,
  }),
})
if (response.status !== 200) {
  throw new Error(`agent_output trigger failed: HTTP ${response.status} body=${response.body}`)
}
