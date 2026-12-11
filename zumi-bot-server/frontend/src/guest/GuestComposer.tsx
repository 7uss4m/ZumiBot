import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'

interface Props {
  running: boolean
  /** False while the socket is down: a send would fail at once, so the box waits. */
  connected: boolean
  onSend: (text: string) => void
  onStop: () => void
}

/**
 * Text only, by design: no attach, `/` menu, `#` refs, mic or picks. The owner's Composer carries all of those and the
 * owner-only state behind them, so the guest gets a plain box in the same look (composer.css).
 */
export function GuestComposer({ running, connected, onSend, onStop }: Props) {
  const [text, setText] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)
  const canSend = connected && !running && text.trim() !== ''

  // Grows with its text up to the same cap as the owner's box, then scrolls.
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, Math.max(200, window.innerHeight * 0.4))}px`
  }, [text])

  const submit = (): void => {
    if (!canSend) return
    onSend(text)
    setText('')
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Enter sends and Shift+Enter breaks the line; an IME's confirming Enter is neither.
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
    e.preventDefault()
    submit()
  }

  return (
    <div className="composer guest-composer">
      <div className="composer-box">
        <div className="composer-field">
          <textarea
            ref={box}
            className="guest-input"
            data-testid="guest-input"
            dir="auto"
            rows={1}
            value={text}
            placeholder={connected ? 'Message' : 'Reconnecting…'}
            aria-label="Message"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
          />
        </div>
        <button
          type="button"
          className={running ? 'send-btn stop' : 'send-btn'}
          data-testid="guest-send"
          aria-label={running ? 'Stop' : 'Send'}
          disabled={running ? false : !canSend}
          onMouseDown={(e) => e.preventDefault()}
          onClick={running ? onStop : submit}
        >
          <svg viewBox="0 0 16 16" aria-hidden="true">
            {running ? (
              <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" fill="currentColor" />
            ) : (
              <path
                d="M8 13V3.5M3.75 7.5L8 3.25l4.25 4.25"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>
        </button>
      </div>
    </div>
  )
}
