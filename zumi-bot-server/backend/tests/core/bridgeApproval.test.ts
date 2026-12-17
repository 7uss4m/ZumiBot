import { expect, it } from 'vitest'
import { rowOfCall } from '../../src/core/ipc/bridgeApproval'

const START = 'mcp__zumibot_processes__start'
const req = { toolName: START, input: { command: 'a' } }
const acp = (id: string, rawInput: object) => ({ id, name: 'AcpCall', input: { title: 'zumibot_processes: start', rawInput } })

it('finds the row with the same input, and is sure only of one it cannot mistake', () => {
  expect(rowOfCall(req, [])).toBeNull()
  expect(rowOfCall(req, [{ id: 'x', name: 'Bash', input: {} }])).toBeNull()
  expect(rowOfCall(req, [acp('1', { command: 'a' }), acp('2', { command: 'b' })])).toEqual({ id: '1', sure: true })
  expect(rowOfCall(req, [acp('1', { wrapped: 1 })])).toEqual({ id: '1', sure: true })
  expect(rowOfCall(req, [acp('1', { wrapped: 1 }), acp('2', { wrapped: 2 })])).toEqual({ id: '2', sure: false })
  expect(rowOfCall(req, [acp('1', { command: 'a' }), acp('2', { command: 'a' })])).toEqual({ id: '2', sure: false })
})
