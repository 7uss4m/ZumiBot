import { createHash } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { readFile as readFileText } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { createClaudeLocator } from '../core/chat/claudeLocator'
import type { createRunEnv } from '../core/chat/shellEnv'
import { resolveBrowserRuntime } from '../core/browser/browserRuntime'
import { serverCredential } from '../core/isolation/authProxy'
import { ContainerRunner, pruneHomes, sweepOwned } from '../core/isolation/containerRunner'
import { AGENT_IMAGE, checkContainer, realContainerDeps, which } from '../core/isolation/containerSupport'
import { IsolationService } from '../core/isolation/isolationService'
import type { HookRuntime } from '../core/isolation/sandboxSettings'
import { PodmanCalls } from '../core/isolation/podmanCalls'
import { checkSandbox, realSupportDeps } from '../core/isolation/sandboxSupport'
import type { ChatStore } from '../core/store/chatStore'
import type { WiringContext } from './context'

/** How a guard hook of this build is started, or null when the build lacks it: its runs are then refused or get no keys. */
export function resolveHook(name: 'sandboxFileHookEntry' | 'grokPathHookEntry' | 'containerEntry'): HookRuntime | null {
  try {
    const rt = resolveBrowserRuntime()
    return isAbsolute(rt.node) && isAbsolute(rt[name]) && existsSync(rt[name])
      ? { node: rt.node, entry: rt[name], electronNode: rt.electronNode }
      : null
  } catch {
    return null
  }
}

/**
 * How the file guard hook is started, or null when this build lacks it (a sandboxed run, and a website visitor's, are then refused
 * rather than run without the guard).
 */
export const resolveFileHook = (): HookRuntime | null => resolveHook('sandboxFileHookEntry')

export interface IsolationNeeds {
  runEnv: Pick<ReturnType<typeof createRunEnv>, 'ready' | 'env'>
  claude: Pick<ReturnType<typeof createClaudeLocator>, 'locate'>
  chats: Pick<ChatStore, 'list'>
  // The audit folder: the levels file is guarded like the log.
  auditDir: string
}

/**
 * Agent isolation (docs/architecture/governance.md): each agent's level, the sandbox and container checks, and Level 3's
 * containers. Pushes no cleanup: endContainers runs in the server's stop sequence, after the runs have stopped.
 */
export async function wireIsolation(ctx: Pick<WiringContext, 'config' | 'dataDir' | 'home' | 'keyDir' | 'out'>, needs: IsolationNeeds) {
  const { config, dataDir, home, keyDir, out } = ctx
  const { runEnv, claude, chats, auditDir } = needs
  // Agent isolation: each agent's level, in the audit folder (guarded like the log). Read once here; only isolation:set writes it.
  const isolation = new IsolationService({
    file: join(auditDir, 'isolation.json'),
    home,
    dataDir,
    keyDir,
    pathEnv: async () => {
      await runEnv.ready()
      return runEnv.env().PATH ?? ''
    },
    checkSupport: async () => {
      await runEnv.ready()
      return checkSandbox(realSupportDeps(runEnv.env().PATH ?? ''))
    },
    // Resolved like the pause hook; a build without it refuses sandboxed runs rather than running them without the guard.
    fileHook: resolveFileHook()
  })
  // A broken file never stops the server and never lets an agent run Off by accident: start() marks it, and every run is refused.
  await isolation.start()
  // Level 3's containers: labelled with this data dir's owner id, so a sweep removes only this server's.
  const containerOwner = createHash('sha256').update(resolve(dataDir)).digest('hex').slice(0, 12)
  // Every podman call below goes through it, so close() can end the ones still running (see endContainers).
  const podmanCalls = new PodmanCalls()
  const podmanOf = async () => {
    await runEnv.ready()
    return which(runEnv.env().PATH ?? '', existsSync, 'podman')
  }
  const sweepContainers = async (): Promise<void> => {
    const podman = await podmanOf().catch(() => null)
    if (podman === null) return
    const n = await sweepOwned(containerOwner, podmanCalls.exec(podman)).catch(() => 0)
    if (n > 0) out(`removed ${n} leftover agent container(s)`)
  }
  const containerBase = {
    image: AGENT_IMAGE,
    owner: containerOwner,
    agentsDir: config.agentsDir,
    stateRoot: join(home, '.local', 'state', 'zumibot-containers', containerOwner),
    priv: {
      home,
      dataDir: resolve(dataDir),
      keyDir,
      claudeHome: join(home, '.claude')
    },
    credential: serverCredential(
      () => process.env,
      join(home, '.claude', '.credentials.json'),
      (p) => readFileText(p, 'utf8')
    )
  }
  // Fake homes of chats deleted since: at start only (a running chat's home must stay).
  const pruneContainerHomes = async (): Promise<void> => {
    const podman = await podmanOf().catch(() => null)
    await pruneHomes(
      containerBase.stateRoot,
      (await chats.list()).map((c) => c.id),
      podman === null ? null : podmanCalls.exec(podman)
    ).catch(() => 0)
  }
  // At shutdown, after stopAll: a run killed past its grace may leave its container. Then the calls still running (a support
  // check from an open Agent Studio, the start-up prune) end too: one left behind outlives the server and writes into its HOME.
  const endContainers = async (): Promise<void> => {
    await sweepContainers()
    await podmanCalls.close()
  }
  isolation.useContainers({
    check: async () => {
      await runEnv.ready()
      return checkContainer(
        realContainerDeps(
          runEnv.env().PATH ?? '',
          async () => {
            const bin = await claude.locate()
            return bin === null ? null : realpathSync(bin)
          },
          podmanCalls
        )
      )
    },
    runner: (c) => {
      const rt = resolveBrowserRuntime()
      if (!isAbsolute(rt.containerEntry) || !existsSync(rt.containerEntry)) return null
      return new ContainerRunner({
        ...containerBase,
        podman: c.podman,
        exec: podmanCalls.exec(c.podman),
        claudeBin: c.claudeBin,
        node: rt.node,
        entry: rt.containerEntry,
        distDir: dirname(rt.containerEntry)
      })
    }
  })
  void sweepContainers().then(pruneContainerHomes)
  return { isolation, endContainers }
}
