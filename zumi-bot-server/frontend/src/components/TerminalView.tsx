import { useCallback, useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import '@xterm/xterm/css/xterm.css'
import { TERMINAL_SCROLLBACK, type TerminalAttach, type TerminalInfo } from '@zumibot/shared/terminals'
import { api } from '../api'
import { isDark } from '../theme'
import { attachIfMounted, enqueueAttach, gateHold, gateRelease, terminalTheme, type AttachQueue, type OutputGate } from '../state/terminals'

/** What one drawn tab lets its panel do: write live output to it, and ask it to take the server's screen again. */
export interface TerminalViewHandle {
  write(data: string): void
  attach(): void
}

/** The parts of the panel its tabs share: the output gate and attach queue are per panel, the views are told apart by shell id. */
export interface TerminalHub {
  gate: OutputGate
  queue: AttachQueue
  views: Map<string, TerminalViewHandle>
}

interface Props {
  hub: TerminalHub
  chatId: string
  /** The shell this tab draws; null for a new tab, which opens its shell once it knows its size. */
  info: TerminalInfo | null
  /** A new Run tab: its shell runs this block's command first. */
  run?: { messageId: string; command: string }
  active: boolean
  onOpened: (info: TerminalInfo) => void
  onOpenFailed: (message: string) => void
  /** The server's newer record, from an attach. */
  onInfo: (info: TerminalInfo) => void
  /** The server no longer has this shell. */
  onGone: () => void
}

const NOT_FOUND = /not found/i
const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))

/** The page's colours as rgb(): a probe resolves light-dark() for the theme showing now. */
function readTheme(host: HTMLElement) {
  const probe = document.createElement('span')
  probe.hidden = true
  host.append(probe)
  const color = (token: string): string => {
    probe.style.color = `var(${token})`
    return getComputedStyle(probe).color
  }
  const theme = terminalTheme(isDark(document.documentElement, window.matchMedia('(prefers-color-scheme: dark)').matches), {
    bg: color('--bg'),
    fg: color('--fg'),
    cursor: color('--accent-text'),
    selection: color('--sel-border')
  })
  probe.remove()
  return theme
}

const fontFamily = (): string => getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim() || 'monospace'

/**
 * One tab's xterm. Every tab stays drawn (the inactive ones are only hidden), so its size is always known and a switch costs nothing.
 * Attaching: hold live output, take the server's screen, reset and draw it at the size it was kept at, release what came in
 * meanwhile, then fit to this window and tell the server if that differs.
 */
export function TerminalView({ hub, chatId, info, run, active, onOpened, onOpenFailed, onInfo, onGone }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const id = useRef<string | null>(info?.id ?? null)
  const sent = useRef({ cols: 0, rows: 0 })
  const mounted = useRef(false)
  const openStarted = useRef(false)
  const live = useRef({ active, onOpened, onOpenFailed, onInfo, onGone, chatId, run })
  live.current = { active, onOpened, onOpenFailed, onInfo, onGone, chatId, run }
  const [error, setError] = useState<string | null>(null)
  const ended = info?.state === 'ended'

  const fitAndSync = useCallback((): void => {
    const el = host.current
    const t = term.current
    if (!el || !t || el.clientWidth === 0 || el.clientHeight === 0) return
    fit.current?.fit()
    const shell = id.current
    if (shell === null || (t.cols === sent.current.cols && t.rows === sent.current.rows)) return
    sent.current = { cols: t.cols, rows: t.rows }
    api.terminals.resize(shell, t.cols, t.rows).catch(() => {})
  }, [])

  // The server's screen, drawn at its own size so the escape sequences land as they were made; fit afterwards.
  const draw = useCallback(
    (r: TerminalAttach, held: string): void => {
      const t = term.current
      if (!t) return
      t.reset()
      t.resize(r.info.cols, r.info.rows)
      sent.current = { cols: r.info.cols, rows: r.info.rows }
      t.write(r.snapshot + held, () => {
        if (term.current !== t) return
        fitAndSync()
        if (live.current.active) t.focus()
      })
    },
    [fitAndSync]
  )

  const attach = useCallback(
    (shell: string): void => {
      enqueueAttach(hub.queue, shell, async () => {
        gateHold(hub.gate, shell)
        try {
          // A job that starts after the view left attaches nothing; one that was in flight when it left detaches once it answers.
          const r = await attachIfMounted(
            () => mounted.current,
            () => api.terminals.attach(shell),
            () => void api.terminals.detach(shell).catch(() => {})
          )
          if (r === null) {
            gateRelease(hub.gate, shell)
            return
          }
          draw(r, gateRelease(hub.gate, shell))
          setError(null)
          live.current.onInfo(r.info)
        } catch (e) {
          // Output held meanwhile is dropped: the screen it belongs to was not drawn.
          gateRelease(hub.gate, shell)
          if (!mounted.current) return
          const message = messageOf(e)
          if (NOT_FOUND.test(message)) live.current.onGone()
          else setError(message)
        }
      })
      // hub is one object for the panel's life.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    },
    [draw]
  )

  // The panel's way to this tab; one object for the view's life, so the panel's map can compare it.
  const handle = useRef<TerminalViewHandle>({
    write: (d) => term.current?.write(d),
    attach: () => {
      if (id.current !== null) attach(id.current)
    }
  })

  // A new tab: the shell opens at the size this tab measured. The ref keeps a development double mount from opening two.
  const openShell = useCallback((): void => {
    if (openStarted.current) return
    openStarted.current = true
    const t = term.current
    fit.current?.fit()
    const { chatId: cid, run: r0 } = live.current
    const cols = t?.cols ?? 80
    const rows = t?.rows ?? 24
    const opening = r0 ? api.terminals.run(cid, r0.messageId, r0.command, cols, rows) : api.terminals.open(cid, cols, rows)
    opening.then(
      (r) => {
        id.current = r.info.id
        if (!mounted.current) {
          // Left while the shell was starting: the shell stays for the next visit; this view only stops watching.
          api.terminals.detach(r.info.id).catch(() => {})
          return
        }
        hub.views.set(r.info.id, handle.current)
        draw(r, '')
        live.current.onOpened(r.info)
      },
      (e: unknown) => live.current.onOpenFailed(messageOf(e))
    )
    // hub is one object for the panel's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draw])

  useEffect(() => {
    const el = host.current
    if (!el) return
    mounted.current = true
    const t = new Terminal({
      cursorBlink: true,
      fontFamily: fontFamily(),
      fontSize: 13,
      scrollback: TERMINAL_SCROLLBACK,
      allowProposedApi: false,
      theme: readTheme(el)
    })
    const fitAddon = new FitAddon()
    t.loadAddon(fitAddon)
    t.loadAddon(new WebLinksAddon())
    t.open(el)
    term.current = t
    fit.current = fitAddon
    const data = t.onData((d) => {
      if (id.current !== null) api.terminals.input(id.current, d).catch(() => {})
    })
    const observer = new ResizeObserver(() => fitAndSync())
    observer.observe(el)
    // Light and dark follow the page: the theme attribute, the colour theme, or the OS preference.
    const retheme = (): void => {
      t.options.theme = readTheme(el)
    }
    const attrs = new MutationObserver(retheme)
    attrs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-accent'] })
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    media.addEventListener('change', retheme)
    if (id.current !== null) {
      hub.views.set(id.current, handle.current)
      attach(id.current)
    } else {
      openShell()
    }
    return () => {
      mounted.current = false
      observer.disconnect()
      attrs.disconnect()
      media.removeEventListener('change', retheme)
      data.dispose()
      const shell = id.current
      if (shell !== null) {
        if (hub.views.get(shell) === handle.current) hub.views.delete(shell)
        api.terminals.detach(shell).catch(() => {})
      }
      t.dispose()
      term.current = null
      fit.current = null
    }
    // One xterm per mounted view; the tab's shell id never changes under it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!active) return
    fitAndSync()
    term.current?.focus()
  }, [active, fitAndSync])

  useEffect(() => {
    if (term.current) term.current.options.disableStdin = ended
  }, [ended])

  return (
    <div
      className={active ? 'terminal-view active' : 'terminal-view'}
      data-testid="terminal-view"
      data-id={info?.id}
      data-active={active}
      aria-hidden={!active}
    >
      <div ref={host} className="terminal-host" data-testid="terminal-host" />
      {error !== null && (
        <div className="terminal-error" role="alert" data-testid="terminal-error">
          <span>{error}</span>
          <button type="button" className="btn small" data-testid="terminal-reattach" onClick={() => handle.current.attach()}>
            Retry
          </button>
        </div>
      )}
    </div>
  )
}
