import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-native-web-vite'
import type { FlowDefinition } from '@threadbase-sh/agent-types'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { Session } from '@/types/api'
import { FlowPicker, UnfinishedSessions } from './FlowPicker'

const flows: FlowDefinition[] = [
  { name: 'build-feature', description: 'Spec, design, build and review a feature', steps: [{ id: 'spec' }, { id: 'dev' }] },
  { name: 'default', description: 'One agent, one review', steps: [{ id: 'work' }, { id: 'review' }] },
  { name: 'fix-website', description: 'תיקון אתר קיים', steps: [{ id: 'fix' }] },
]

const unfinished: Session[] = [
  {
    id: 'sess-1', status: 'idle', subStatus: null, ptyAttached: false, projectPath: '/work/site', projectName: 'site', lastOutput: '',
    elapsedMs: 0, promptCount: 1, startedAt: '2026-12-19T00:00:00Z', sessionName: 'Make the header smaller',
    flow: { name: 'fix-website' }, ending: 'stopped',
  },
]

// The story has no server: the cache is seeded, and an unseeded key fails its
// read and shows the error state.
function Demo({ list, flows: seeded, sessions }: { list?: boolean; flows?: FlowDefinition[]; sessions?: Session[] }) {
  const [client] = useState(() => {
    const qc = new QueryClient()
    if (seeded) qc.setQueryData(['flows', 'srv'], seeded)
    if (sessions) qc.setQueryData(['sessions-unfinished', 'srv', '/work/site'], sessions)
    return qc
  })
  return (
    <QueryClientProvider client={client}>
      {list ? (
        <UnfinishedSessions serverId="srv" folder={{ path: '/work/site', name: 'site' }} onClose={() => {}} onOpen={() => {}} />
      ) : (
        <FlowPicker serverId="srv" onClose={() => {}} onStart={() => {}} />
      )}
    </QueryClientProvider>
  )
}

const meta: Meta<typeof Demo> = {
  title: 'browse/FlowPicker',
  component: Demo,
}

export default meta
type Story = StoryObj<typeof Demo>

export const Flows: Story = { args: { flows } }
export const DefaultOnly: Story = { args: { flows: [] } }
export const Unfinished: Story = { args: { list: true, sessions: unfinished } }
export const NoneUnfinished: Story = { args: { list: true, sessions: [] } }
export const UnfinishedFailed: Story = { args: { list: true } }
