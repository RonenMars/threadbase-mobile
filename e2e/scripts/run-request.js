/* global E2E_MOCK_SERVER_URL, CLEAR */
const base = String(typeof E2E_MOCK_SERVER_URL === 'string' && E2E_MOCK_SERVER_URL || 'http://localhost:7071')
  .replace(/\/$/, '').replace('10.0.2.2', '127.0.0.1')
const response = http.request(`${base}/__test__/run-request`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: 'Bearer mock-key-123' },
  body: JSON.stringify({ clear: CLEAR === 'true' }),
})
if (response.status !== 200) throw new Error('Could not update run request fixture')
