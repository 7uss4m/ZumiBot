import { expect, it, vi } from 'vitest'
import type { ChatMeta } from '@zumibot/shared/types'
import { PRIVATE_PR_REFUSAL, PRIVATE_REFUSAL } from '@zumibot/shared/privateChat'
import { createWorkflowsHandlers, type WorkflowsHandlerDeps } from '../../src/rpc/handlers/workflowsHandlers'
import { PullRequests, type PullRequestsDeps } from '../../src/core/github/pullRequests'

const meta = (id: string): ChatMeta => ({
  id,
  agentName: 'agent',
  title: id,
  cwd: '/tmp',
  sessionId: null,
  createdAt: 0,
  updatedAt: 0,
  inFlight: false,
  ...(id === 'private' ? { private: true } : {})
})
it('private workflow input stays out while ordinary input reaches the runner', async () => {
  const run = vi.fn()
  const d = {
    chats: {
      get: async (id: string) => meta(id),
      loadItems: async (id: string) => [{ type: 'assistant', text: id === 'private' ? 'PRIVATE_WORKFLOW' : 'OPEN_WORKFLOW' }]
    },
    workflowStore: { list: async () => [{ id: 'flow', name: 'Flow' }] },
    workflowRunner: { run }
  } as unknown as WorkflowsHandlerDeps
  const handlers = createWorkflowsHandlers(d, {} as Parameters<typeof createWorkflowsHandlers>[1])
  await expect(handlers['workflows:runFromChat']!('private', '', 'flow')).rejects.toThrow(PRIVATE_REFUSAL)
  await handlers['workflows:runFromChat']!('open', '', 'flow')
  expect(JSON.stringify(run.mock.calls)).not.toContain('PRIVATE_WORKFLOW')
  expect(JSON.stringify(run.mock.calls)).toContain('OPEN_WORKFLOW')
})
it('private PR text never reaches github', async () => {
  const gh = vi.fn()
  const prs = new PullRequests({ store: { get: async () => meta('private') }, gh } as unknown as PullRequestsDeps)
  await expect(prs.createPr('private', { title: 'PRIVATE_PR', body: 'secret', draft: true })).rejects.toThrow(PRIVATE_PR_REFUSAL)
  expect(gh).not.toHaveBeenCalled()
})

it('private workflow inputs treat deletion after gathering as private', async () => {
  let gathered = false
  const run = vi.fn()
  const d = {
    chats: {
      get: async () => (gathered ? null : meta('open')),
      loadItems: async () => {
        gathered = true
        return [{ type: 'assistant', text: 'DELETED_WORKFLOW' }]
      }
    },
    workflowStore: { list: async () => [{ id: 'flow', name: 'Flow' }] },
    workflowRunner: { run }
  } as unknown as WorkflowsHandlerDeps
  const handlers = createWorkflowsHandlers(d, {} as Parameters<typeof createWorkflowsHandlers>[1])
  await expect(handlers['workflows:runFromChat']!('open', '', 'flow')).rejects.toThrow(PRIVATE_REFUSAL)
  expect(run).not.toHaveBeenCalled()
})
