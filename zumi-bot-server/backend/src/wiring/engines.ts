import { createClaudeLocator } from '../core/chat/claudeLocator'
import { createDropsTurnProbe } from '../core/chat/dropsTurnProbe'
import { createRunEnv } from '../core/chat/shellEnv'
import { createThinkingProbe } from '../core/chat/thinkingDisplay'
import { createCodexInfo, listCodexModels } from '../core/codex/codexInfo'
import { defaultCodexLocateDeps, locateCodex } from '../core/codex/codexLocator'
import { createAgyInfo, listAgyModels } from '../core/agy/agyInfo'
import { defaultAgyLocateDeps, locateAgy } from '../core/agy/agyLocator'
import { createOllamaInfo, DEFAULT_OLLAMA_URL, normalizeOllamaUrl } from '../core/ollama/ollamaInfo'
import { createGrokInfo, listGrokModels } from '../core/grok/grokInfo'
import { defaultGrokLocateDeps, locateGrok } from '../core/grok/grokLocator'
import type { SettingsStore } from '../core/store/settingsStore'

/** Where the claude binary is, and the user's shell environment every run gets (docs/architecture/engines.md). */
export function wireRunEnv(needs: { settings: SettingsStore }) {
  const claude = createClaudeLocator(needs.settings)
  const runEnv = createRunEnv()
  return { claude, runEnv }
}

/** The CLI flag probes and the Codex binary's lookup, each resolved on first use against the run env. */
export function wireEngineProbes(needs: { runEnv: ReturnType<typeof createRunEnv>; ollamaUrl?: () => string }) {
  const { runEnv } = needs
  // Asked lazily by a chat's first attempt, after locate has readied the run env, so it sees the same PATH as the runs.
  const thinkingProbe = createThinkingProbe({ env: () => runEnv.env() })
  // The same, for the flag that makes a cut declare the turn it discards (docs/architecture/edit-resend-fork.md).
  const dropsTurnProbe = createDropsTurnProbe({ env: () => runEnv.env() })
  // Like claude.locate: resolved on first use, cached on success; a miss is not cached, so installing codex later works.
  let codexBin: Promise<string | null> | null = null
  const locateCodexOnce = (): Promise<string | null> => {
    if (!codexBin) {
      // On the interactive PATH runs get (nvm lives in .bashrc), not this process's: the desktop shell's lacks nvm.
      const p = runEnv.ready().then(() => locateCodex(defaultCodexLocateDeps(null, runEnv.env().PATH ?? '')))
      codexBin = p
      void p.then(
        (r) => {
          if (r === null && codexBin === p) codexBin = null
        },
        () => {
          if (codexBin === p) codexBin = null
        }
      )
    }
    return codexBin
  }
  const codexLocate = async (): Promise<string | null> => {
    return locateCodexOnce()
  }
  const codexInfo = createCodexInfo({ locate: codexLocate, list: (bin) => listCodexModels(bin, { env: runEnv.env() }) })
  // Like codexLocate: resolved on first use, cached on success; a miss is not cached, so installing agy later works.
  let agyBin: Promise<string | null> | null = null
  const locateAgyOnce = (): Promise<string | null> => {
    if (!agyBin) {
      const p = runEnv.ready().then(() => locateAgy(defaultAgyLocateDeps(null, runEnv.env().PATH ?? '')))
      agyBin = p
      void p.then(
        (r) => {
          if (r === null && agyBin === p) agyBin = null
        },
        () => {
          if (agyBin === p) agyBin = null
        }
      )
    }
    return agyBin
  }
  const agyLocate = async (): Promise<string | null> => locateAgyOnce()
  const agyInfo = createAgyInfo({ locate: agyLocate, list: (bin) => listAgyModels(bin, { env: runEnv.env() }) })
  const ollamaUrl = () => normalizeOllamaUrl(needs.ollamaUrl?.() ?? process.env['OLLAMA_HOST'] ?? DEFAULT_OLLAMA_URL)
  const ollamaInfo = createOllamaInfo({ url: ollamaUrl })
  const ollamaLocate = async (): Promise<string | null> => {
    const info = await ollamaInfo()
    return info.found ? ollamaUrl() : null
  }
  // The same for grok.
  let grokBin: Promise<string | null> | null = null
  const locateGrokOnce = (): Promise<string | null> => {
    if (!grokBin) {
      const p = runEnv.ready().then(() => locateGrok(defaultGrokLocateDeps(null, runEnv.env().PATH ?? '')))
      grokBin = p
      void p.then(
        (r) => {
          if (r === null && grokBin === p) grokBin = null
        },
        () => {
          if (grokBin === p) grokBin = null
        }
      )
    }
    return grokBin
  }
  const grokLocate = async (): Promise<string | null> => locateGrokOnce()
  const grokInfo = createGrokInfo({ locate: grokLocate, list: (bin) => listGrokModels(bin, { env: runEnv.env() }) })
  return { thinkingProbe, dropsTurnProbe, codexLocate, codexInfo, agyLocate, agyInfo, ollamaLocate, ollamaInfo, ollamaUrl, grokLocate, grokInfo }
}

export type ClaudeLocator = ReturnType<typeof wireRunEnv>['claude']
export type RunEnv = ReturnType<typeof wireRunEnv>['runEnv']
