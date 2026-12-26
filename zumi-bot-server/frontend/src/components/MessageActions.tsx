import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { REACTIONS } from '@zumibot/shared/types'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import type { Reminder } from '@zumibot/shared/reminders'
import type { ChatRating, Rating } from '@zumibot/shared/ratings'
import { browserZone } from '../state/later'
import { messageReminderText, reminderWhen } from '../state/reminders'
import { RemindMenu } from './RemindMenu'
import { RateButtons } from './RateControl'
import { pressSpeak, useSpeechSettings } from '../useSpeech'
import { BoardIcon, CheckIcon, CopyIcon, ReplyIcon, SpeakerIcon, StopIcon } from './MessageIcons'
import { SpeakButton } from './SpeakButton'

// The reaction picker's width (8 emoji buttons and padding), so it can be kept inside the window.
const PICKER_WIDTH = 276
// The remind menu's width (.remind-menu).
const REMIND_WIDTH = 220

function SmileIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="5.75" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.6 9.4a2.9 2.9 0 0 0 4.8 0" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      <circle cx="6.1" cy="6.6" r="0.85" fill="currentColor" />
      <circle cx="9.9" cy="6.6" r="0.85" fill="currentColor" />
    </svg>
  )
}

export function EditIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M10.25 2.75 13.25 5.75 6 13H3v-3z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ResendIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M13 8a5 5 0 1 1-1.5-3.55M13 2.75V5.5h-2.75"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function RevertIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 8a5 5 0 1 0 1.5-3.55M3 2.75V5.5h2.75"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

export function ForkIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="4.25" cy="3.25" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="11.75" cy="3.25" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="8" cy="12.75" r="1.5" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M4.25 4.75V6a2 2 0 0 0 2 2h3.5a2 2 0 0 0 2-2V4.75M8 8v3.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ExportIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 2.5v7.25M5.25 7 8 9.75 10.75 7M2.75 10.25v1.5c0 .97.78 1.75 1.75 1.75h7c.97 0 1.75-.78 1.75-1.75v-1.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

// Bars on a time axis, staggered: the reply's steps as Turn X-ray draws them.
function XrayIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2.5 2.5v11h11" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M5 5h3.5M7 8h4.5M6 11h2.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function BellIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M4 11V7.25a4 4 0 0 1 8 0V11l1.25 1.25H2.75zM6.5 14a1.6 1.6 0 0 0 3 0"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function UnreadIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M13.25 8.5v3.25a1.75 1.75 0 0 1-1.75 1.75h-7a1.75 1.75 0 0 1-1.75-1.75v-6A1.75 1.75 0 0 1 4.5 4H9"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path d="M3 5.25 8 8.75l1.6-1.1" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="12.5" cy="4.25" r="2" fill="currentColor" />
    </svg>
  )
}

function MoreIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.25" fill="currentColor" />
      <circle cx="8" cy="8" r="1.25" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.25" fill="currentColor" />
    </svg>
  )
}

/** One item of the More menu. `onSelect` gets the More button's box, for a popover that anchors there. */
interface MoreItem {
  testId: string
  label: string
  icon: ReactNode
  disabled?: boolean
  tip?: string
  onSelect: (rect: DOMRect) => void
}

/** The toolbar's More button: the less used actions, kept off the row so it stays short. `onOpenChange` keeps the toolbar shown while it is open. */
function MoreControl({ items, onOpenChange }: { items: MoreItem[]; onOpenChange: (open: boolean) => void }) {
  const [anchor, setAnchor] = useState<{ style: CSSProperties; rect: DOMRect } | null>(null)
  const close = useCallback(() => {
    setAnchor(null)
    onOpenChange(false)
  }, [onOpenChange])
  const menuRef = useRef<HTMLDivElement>(null)
  useDismiss(anchor !== null, close, menuRef)
  useFitInViewport(menuRef, anchor?.style ?? null)
  // Fixed to the window, so scrolling the messages would leave it behind.
  useEffect(() => {
    if (anchor === null) return
    window.addEventListener('scroll', close, true)
    return () => window.removeEventListener('scroll', close, true)
  }, [anchor, close])
  if (items.length === 0) return null
  return (
    <>
      <button
        type="button"
        className="msg-action"
        data-testid="more-actions-button"
        aria-label="More actions"
        data-tip="More"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (anchor) return close()
          const rect = e.currentTarget.getBoundingClientRect()
          // Its right edge on the button's; opens upward unless the message is near the top of the window.
          const right = Math.max(8, window.innerWidth - rect.right)
          const style: CSSProperties =
            rect.top > 240 ? { right, bottom: window.innerHeight - rect.top + 4 } : { right, top: rect.bottom + 4 }
          setAnchor({ style, rect })
          onOpenChange(true)
        }}
      >
        <MoreIcon />
      </button>
      {anchor &&
        createPortal(
          <div
            ref={menuRef}
            className="menu msg-more-menu"
            role="menu"
            aria-label="More actions"
            data-testid="more-actions-menu"
            style={anchor.style}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {items.map((item) => (
              <button
                key={item.testId}
                type="button"
                role="menuitem"
                data-testid={item.testId}
                disabled={item.disabled}
                data-tip={item.tip}
                onClick={() => {
                  const rect = anchor.rect
                  close()
                  item.onSelect(rect)
                }}
              >
                {item.icon}
                <span className="menu-text">{item.label}</span>
              </button>
            ))}
          </div>,
          document.body
        )}
    </>
  )
}

/** One action button; the same look beside user and agent messages. */
function ActionButton({
  testId,
  label,
  disabled,
  onClick,
  children
}: {
  testId: string
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="msg-action"
      data-testid={testId}
      aria-label={label}
      data-tip={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  )
}

/** The copy button: its icon turns into a check for a moment. */
function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <ActionButton
      testId="copy-button"
      label={copied ? 'Copied' : 'Copy'}
      onClick={() =>
        void navigator.clipboard.writeText(text).then(
          () => setCopied(true),
          () => setCopied(false)
        )
      }
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </ActionButton>
  )
}

/** The message a reminder is about: its chat and item. */
export interface RemindTarget {
  chatId: string
  itemId: string
}

/** Remind me about this: the bell and its preset menu. `onOpenChange` lets the toolbar stay shown while the menu is open. */
function RemindControl({ text, remind, onOpenChange }: { text: string; remind: RemindTarget; onOpenChange: (open: boolean) => void }) {
  const [anchor, setAnchor] = useState<CSSProperties | null>(null)
  const close = useCallback(() => {
    setAnchor(null)
    onOpenChange(false)
  }, [onOpenChange])
  return (
    <>
      <button
        type="button"
        className="msg-action"
        data-testid="remind-button"
        aria-label="Remind me about this"
        data-tip="Remind me about this"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (anchor) {
            close()
            return
          }
          const r = e.currentTarget.getBoundingClientRect()
          const left = Math.max(8, Math.min(r.left, window.innerWidth - REMIND_WIDTH - 8))
          // Opens upward, unless the message is too close to the top of the window (the reaction picker's rule).
          setAnchor(r.top > 240 ? { left, bottom: window.innerHeight - r.top + 4 } : { left, top: r.bottom + 4 })
          onOpenChange(true)
        }}
      >
        <BellIcon />
      </button>
      {anchor && (
        <RemindMenu
          text={messageReminderText(text)}
          target={{ kind: 'chat', chatId: remind.chatId, itemId: remind.itemId }}
          via="message"
          anchor={anchor}
          onDone={close}
        />
      )}
    </>
  )
}

/** A read-only chat (agent to agent): the only thing to do to a message is copy it. */
export function CopyActions({ text }: { text: string }) {
  return (
    <div className="msg-actions" data-testid="copy-actions">
      <CopyButton text={text} />
    </div>
  )
}

interface UserProps {
  /** The message's text, for Copy. */
  text: string
  /** Edit and Resend are absent while sending can't happen (offline, no claude); Copy and Fork stay. */
  onEdit?: () => void
  onResend?: () => void
  /** Absent where the engine can't fork (the `fork` cap). */
  onFork?: () => void
  /** That action's request is on its way: its button waits. */
  resendBusy: boolean
  forkBusy: boolean
  /** Absent where a reminder cannot be set (the island popup, a message not stored yet): no bell. */
  remind?: RemindTarget
  /** Opens the Send to Board / Night Shift popover anchored to the More button; absent where unavailable (island, unsaved). */
  onSendToBoard?: (rect: DOMRect) => void
}

/** The buttons beside a user message, shown while it is hovered. From the bubble outward: edit, remind, copy, then More (send to board, fork, resend). */
export function UserMessageActions({ text, onEdit, onResend, onFork, resendBusy, forkBusy, remind, onSendToBoard }: UserProps) {
  const [remindOpen, setRemindOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const more: MoreItem[] = []
  if (onResend) more.push({ testId: 'resend-button', label: 'Resend', icon: <ResendIcon />, disabled: resendBusy, onSelect: onResend })
  if (onFork) more.push({ testId: 'fork-button', label: 'Fork', icon: <ForkIcon />, disabled: forkBusy, onSelect: onFork })
  if (onSendToBoard) more.push({ testId: 'send-to-board-button', label: 'Send to board', icon: <BoardIcon />, onSelect: onSendToBoard })
  return (
    <div className={remindOpen || moreOpen ? 'msg-actions open' : 'msg-actions'} data-testid="user-message-actions">
      <MoreControl items={more} onOpenChange={setMoreOpen} />
      <CopyButton text={text} />
      {remind && <RemindControl text={text} remind={remind} onOpenChange={setRemindOpen} />}
      {onEdit && (
        <ActionButton testId="edit-button" label="Edit" onClick={onEdit}>
          <EditIcon />
        </ActionButton>
      )}
    </div>
  )
}

interface Props {
  speechChat?: { id: string; private?: true }
  /** The message's item id: Read aloud keys its audio by it. Absent = no Read aloud. */
  itemId?: string
  /** The message's text, as the agent wrote it (markdown). */
  text: string
  onReply: () => void
  onReact: (emoji: string) => void
  /** Absent where Resend doesn't apply: only the latest answer resends the message above it. */
  onResend?: () => void
  resendBusy?: boolean
  /** Absent where the engine can't fork (the `fork` cap). */
  onFork?: () => void
  forkBusy: boolean
  onMarkUnread: () => void
  /** Opens Export with this reply picked; absent where no Export dialog can open (the island popup). */
  onExport?: () => void
  /** Opens this reply's Turn X-ray in the side panel; absent where there is no side panel (the island popup). */
  onXray?: () => void
  /** Absent where a reminder cannot be set (the island popup): no bell. */
  remind?: RemindTarget
  /** Opens the Send to Board / Night Shift popover anchored to the More button; absent where unavailable (island). */
  onSendToBoard?: (rect: DOMRect) => void
  /** Absent where a reply cannot be rated: island, read-only, a running turn. */
  rate?: { current: ChatRating | null; onRate: (rating: Rating | null, note: string | null) => Promise<void> }
  /** File revert for a reply that changed files; absent when the turn changed none or revert is unavailable. */
  revert?: { label: string; disabled: boolean; tip?: string; onSelect: () => void }
}

/** The buttons beside an agent message, shown while it is hovered: reply, copy, rate, remind, mark unread, then More (read aloud, react, resend, fork, revert, X-ray, export, send to board). */
export function MessageActions({
  speechChat,
  itemId,
  text,
  onReply,
  onReact,
  onResend,
  resendBusy = false,
  onFork,
  forkBusy,
  onMarkUnread,
  onExport,
  onXray,
  remind,
  onSendToBoard,
  rate,
  revert
}: Props) {
  const [picker, setPicker] = useState<CSSProperties | null>(null)
  const [remindOpen, setRemindOpen] = useState(false)
  const [rateOpen, setRateOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const speech = useSpeechSettings()
  const speakId = speechChat && !speechChat.private ? itemId : undefined
  const closePicker = useCallback(() => setPicker(null), [])
  // Its buttons grow on a touch screen, past PICKER_WIDTH.
  const pickerRef = useRef<HTMLDivElement>(null)
  useDismiss(picker !== null, closePicker, pickerRef)
  useFitInViewport(pickerRef, picker)

  // The picker is fixed to the window, so scrolling the messages would leave it behind.
  useEffect(() => {
    if (picker === null) return
    window.addEventListener('scroll', closePicker, true)
    return () => window.removeEventListener('scroll', closePicker, true)
  }, [picker, closePicker])

  // The reaction picker opens where the More button is: its menu item is gone once clicked.
  const openPicker = (r: DOMRect) => {
    const left = Math.max(8, Math.min(r.left, window.innerWidth - PICKER_WIDTH - 8))
    // Opens upward, unless the message is too close to the top of the window.
    setPicker(r.top > 56 ? { left, bottom: window.innerHeight - r.top + 4 } : { left, top: r.bottom + 4 })
  }
  const more: MoreItem[] = []
  if (speech && speakId !== undefined) {
    more.push({
      testId: 'read-aloud-button',
      label: speaking ? 'Stop reading' : 'Read aloud',
      icon: speaking ? <StopIcon /> : <SpeakerIcon />,
      onSelect: () => pressSpeak(speakId, text, speech, speechChat?.id)
    })
  }
  more.push({ testId: 'react-button', label: 'Add reaction', icon: <SmileIcon />, onSelect: openPicker })
  if (onResend) more.push({ testId: 'resend-button', label: 'Resend', icon: <ResendIcon />, disabled: resendBusy, onSelect: onResend })
  if (onFork) more.push({ testId: 'fork-button', label: 'Fork', icon: <ForkIcon />, disabled: forkBusy, onSelect: onFork })
  if (revert) {
    more.push({
      testId: 'revert-button',
      label: revert.label,
      icon: <RevertIcon />,
      disabled: revert.disabled,
      ...(revert.tip !== undefined ? { tip: revert.tip } : {}),
      onSelect: revert.onSelect
    })
  }
  if (onXray) more.push({ testId: 'xray-button', label: 'Turn X-ray', icon: <XrayIcon />, onSelect: onXray })
  if (onExport) more.push({ testId: 'export-button', label: 'Export reply', icon: <ExportIcon />, onSelect: onExport })
  if (onSendToBoard) more.push({ testId: 'send-to-board-button', label: 'Send to board', icon: <BoardIcon />, onSelect: onSendToBoard })

  return (
    <div
      className={picker || remindOpen || rateOpen || moreOpen || speaking ? 'msg-actions open' : 'msg-actions'}
      data-testid="message-actions"
    >
      <button type="button" className="msg-action" data-testid="reply-button" aria-label="Reply" data-tip="Reply" onClick={onReply}>
        <ReplyIcon />
      </button>
      <CopyButton text={text} />
      {speakId !== undefined && <SpeakButton chatId={speechChat?.id} id={speakId} text={text} hideIdle onActiveChange={setSpeaking} />}
      {rate && <RateButtons current={rate.current} onRate={rate.onRate} onOpenChange={setRateOpen} />}
      {remind && <RemindControl text={text} remind={remind} onOpenChange={setRemindOpen} />}
      <ActionButton testId="mark-unread-button" label="Mark unread" onClick={onMarkUnread}>
        <UnreadIcon />
      </ActionButton>
      <MoreControl items={more} onOpenChange={setMoreOpen} />
      {picker && (
        <div
          ref={pickerRef}
          className="menu reaction-menu"
          role="menu"
          aria-label="Reactions"
          data-testid="reaction-menu"
          style={picker}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {REACTIONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              role="menuitem"
              aria-label={`React with ${emoji}`}
              onClick={() => {
                onReact(emoji)
                setPicker(null)
              }}
            >
              {emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Under a message that has an open reminder: when it fires. Clicking opens the Inbox's Reminders. A fired one is marked `due`. */
export function ReminderChip({ reminder, own = false, onOpen }: { reminder: Reminder; own?: boolean; onOpen?: () => void }) {
  const cls = ['message-reminder', own ? 'own' : '', reminder.firedAt !== null ? 'due' : ''].filter(Boolean).join(' ')
  return (
    <button type="button" className={cls} data-testid="message-reminder" disabled={!onOpen} onClick={onOpen}>
      <span aria-hidden="true">⏰</span> {reminderWhen(reminder, Date.now(), browserZone())}
    </button>
  )
}

/** The reactions under an agent message; clicking one takes it off. */
export function Reactions({ emojis, onToggle }: { emojis: string[]; onToggle: (emoji: string) => void }) {
  return (
    <div className="reactions" data-testid="reactions">
      {emojis.map((emoji) => (
        <button
          key={emoji}
          type="button"
          className="reaction"
          aria-pressed="true"
          aria-label={`Remove reaction ${emoji}`}
          data-tip="Remove reaction"
          onClick={() => onToggle(emoji)}
        >
          {emoji}
        </button>
      ))}
    </div>
  )
}
