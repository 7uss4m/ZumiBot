import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import {
  helperScripts,
  InputIpcClient,
  parseInputCommand,
  serveInputIpc,
  type InputIpcService
} from '../../src/core/terminalInput/inputIpc'
import type { InputOwner } from '../../src/core/terminalInput/inputRequests'

let artifact: string
beforeAll(async () => {
  artifact = await mkdtemp(join(tmpdir(), 'cb-input-helper-test-'))
  await build({
    root: resolve('zumi-bot-server/backend'),
    configFile: resolve('zumi-bot-server/backend/vite.config.ts'),
    build: { outDir: artifact },
    logLevel: 'silent'
  })
}, 60000)
afterAll(async () => {
  await rm(artifact, { recursive: true, force: true })
})

const owner: InputOwner = { chatId: 'c', turnId: 't', agent: () => 'a' }
const run = (command: string, args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(command, args, { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (d: Buffer) => (out += d.toString()))
    child.on('close', (code) => done({ code, out }))
  })

describe('terminal input helper', () => {
  it('quotes paths for sh', () => {
    const s = helperScripts({ node: "/opt/it's/node", entry: '/x/inputHelper.mjs', electronNode: true })
    expect(s.ask).toBe(`#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec '/opt/it'\\''s/node' '/x/inputHelper.mjs' ask "$@"\n`)
    expect(s.link).toContain(' link "$@"')
  })

  it('refuses commands the server would refuse', () => {
    expect(() => parseInputCommand({ type: 'link', url: 'javascript:x' })).toThrow()
    expect(() => parseInputCommand({ type: 'ask', program: 'bash', prompt: 'x' })).toThrow()
    expect(() => parseInputCommand({ type: 'ask', program: 'sudo', prompt: 'x', extra: 1 })).toThrow()
    expect(parseInputCommand({ type: 'ask', program: 'git', prompt: 'p' })).toEqual({ type: 'ask', program: 'git', prompt: 'p' })
  })

  it.runIf(process.platform !== 'win32')(
    'answers over the socket, opens links, and refuses a parent that is not sudo, ssh or git',
    async () => {
      const asks: unknown[] = [],
        links: string[] = []
      const service: InputIpcService = {
        ask: async (o, p) => {
          asks.push({ o: o.chatId, ...p })
          return { ok: true, value: 'hunter2' }
        },
        link: async (_o, url) => {
          links.push(url)
          return true
        }
      }
      const ipc = await serveInputIpc({
        service,
        runtime: { node: process.execPath, entry: join(artifact, 'inputHelper.mjs'), electronNode: false }
      })
      try {
        const turn = ipc.createInputTurn(owner)
        const env = turn.env
        expect((await stat(env.SUDO_ASKPASS!)).mode & 0o777).toBe(0o700)
        expect(env.SSH_ASKPASS).toBe(env.SUDO_ASKPASS)
        expect(env.GIT_ASKPASS).toBe(env.SUDO_ASKPASS)

        // The wire, as a helper under sudo would use it.
        const client = await InputIpcClient.connect(env.ZUMIBOT_INPUT_IPC!, env.ZUMIBOT_INPUT_CAPABILITY!)
        expect(await client.ask({ program: 'sudo', prompt: '[sudo] password: ' }, new AbortController().signal)).toEqual({
          ok: true,
          value: 'hunter2'
        })
        client.close()

        expect(await run(env.BROWSER!, ['https://github.com/login/device'], env)).toEqual({ code: 0, out: '' })
        expect(links).toEqual(['https://github.com/login/device'])
        expect((await run(env.BROWSER!, ['file:///etc/passwd'], env)).code).toBe(1)

        // Run by node, not sudo: no card and no answer, whatever the arguments say.
        asks.length = 0
        expect(await run(env.SUDO_ASKPASS!, ['[sudo] password for sam: '], env)).toEqual({ code: 1, out: '' })
        expect(asks).toEqual([])

        turn.dispose()
        expect((await run(env.BROWSER!, ['https://x.test/'], env)).code).toBe(1)
      } finally {
        await ipc.close()
      }
    }
  )
})
