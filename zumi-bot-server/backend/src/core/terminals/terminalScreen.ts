import { Terminal } from '@xterm/headless'
import { SerializeAddon } from '@xterm/addon-serialize'
import { TERMINAL_SCROLLBACK } from '@zumibot/shared/terminals'

/** A headless copy of one terminal's screen. The serialized snapshot redraws full-screen programs (vim, htop) in a browser that attaches late. */
export interface TerminalScreen {
  write(data: string): void
  resize(cols: number, rows: number): void
  /** Waits for pending writes, then serializes screen, scrollback and the active (normal or alternate) buffer. */
  snapshot(): Promise<string>
  /** The program set a window title (OSC 0/2); the raw text, unfiltered. */
  onTitle(cb: (title: string) => void): void
  dispose(): void
}

function build(cols: number, rows: number) {
  // allowProposedApi: SerializeAddon reads buffer internals xterm marks as proposed.
  // logLevel off: xterm console.errors every malformed sequence with its code points, so `cat` of a binary would leak output into the server log.
  const term = new Terminal({ cols, rows, scrollback: TERMINAL_SCROLLBACK, allowProposedApi: true, logLevel: 'off' })
  const serialize = new SerializeAddon()
  term.loadAddon(serialize)
  const screen: TerminalScreen = {
    write: (data) => term.write(data),
    resize: (c, r) => term.resize(c, r),
    // write() is queued and parsed asynchronously; an empty write's callback fires after everything before it.
    snapshot: () => new Promise((resolve) => term.write('', () => resolve(serialize.serialize()))),
    onTitle: (cb) => {
      term.onTitleChange(cb)
    },
    dispose: () => term.dispose()
  }
  return { term, screen }
}

export function createTerminalScreen(cols: number, rows: number): TerminalScreen {
  return build(cols, rows).screen
}

/** Tests only: the screen plus a look at the active buffer. Production code uses createTerminalScreen. */
export function createTerminalScreenForTest(cols: number, rows: number) {
  const { term, screen } = build(cols, rows)
  return {
    screen,
    bufferType: (): 'normal' | 'alternate' => term.buffer.active.type,
    text: (): string => {
      const buf = term.buffer.active
      const lines: string[] = []
      for (let i = 0; i < buf.length; i++) lines.push(buf.getLine(i)?.translateToString(true) ?? '')
      return lines.join('\n')
    }
  }
}
