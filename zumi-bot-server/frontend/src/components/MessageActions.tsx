import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { REACTIONS } from '@zumibot/shared/types'
import { useDismiss } from '../useDismiss'
import { useFitInViewport } from '../useFitInViewport'
import type { Reminder } from '@zumibot/shared/reminders'
import { browserZone } from '../state/later'
import { messageReminderText, reminderWhen } from '../state/reminders'
import { RemindMenu } from './RemindMenu'
import { BoardIcon, CheckIcon, CopyIcon, ReplyIcon } from './MessageIcons'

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
  /** Opens the Send to Board / Night Shift popover anchored to this button; absent where unavailable (island, unsaved). */
  onSendToBoard?: (rect: DOMRect) => void
}

/** Shared Send to Board / Night Shift toolbar button for both user and agent messages. */
function SendToBoardButton({ onSendToBoard }: { onSendToBoard: (rect: DOMRect) => void }) {
  return (
    <button
      type="button"
      className="msg-action"
      data-testid="send-to-board-button"
      aria-label="Send to board"
      data-tip="Send to board / Night Shift"
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => onSendToBoard(e.currentTarget.getBoundingClientRect())}
    >
      <BoardIcon />
    </button>
  )
}

/** The buttons beside a user message, shown while it is hovered. From the bubble outward: edit, resend, fork, send to board, remind, copy. */
export function UserMessageActions({ text, onEdit, onResend, onFork, resendBusy, forkBusy, remind, onSendToBoard }: UserProps) {
  const [remindOpen, setRemindOpen] = useState(false)
  return (
    <div className={remindOpen ? 'msg-actions open' : 'msg-actions'} data-testid="user-message-actions">
      <CopyButton text={text} />
      {remind && <RemindControl text={text} remind={remind} onOpenChange={setRemindOpen} />}
      {onSendToBoard && <SendToBoardButton onSendToBoard={onSendToBoard} />}
      {onFork && (
        <ActionButton testId="fork-button" label="Fork" disabled={forkBusy} onClick={onFork}>
          <ForkIcon />
        </ActionButton>
      )}
      {onResend && (
        <ActionButton testId="resend-button" label="Resend" disabled={resendBusy} onClick={onResend}>
          <ResendIcon />
        </ActionButton>
      )}
      {onEdit && (
        <ActionButton testId="edit-button" label="Edit" onClick={onEdit}>
          <EditIcon />
        </ActionButton>
      )}
    </div>
  )
}

interface Props {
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
  /** Opens the Send to Board / Night Shift popover anchored to this button; absent where unavailable (island). */
  onSendToBoard?: (rect: DOMRect) => void
}

/** The buttons beside an agent message, shown while it is hovered: react, reply, copy, resend, fork, X-ray, export, send to board, remind and mark unread. */
export function MessageActions({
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
  onSendToBoard
}: Props) {
  const [picker, setPicker] = useState<CSSProperties | null>(null)
  const [remindOpen, setRemindOpen] = useState(false)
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

  return (
    <div className={picker || remindOpen ? 'msg-actions open' : 'msg-actions'} data-testid="message-actions">
      <button
        type="button"
        className="msg-action"
        data-testid="react-button"
        aria-label="Add reaction"
        data-tip="Add reaction"
        aria-haspopup="menu"
        aria-expanded={picker !== null}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (picker) {
            setPicker(null)
            return
          }
          const r = e.currentTarget.getBoundingClientRect()
          const left = Math.max(8, Math.min(r.left, window.innerWidth - PICKER_WIDTH - 8))
          // Opens upward, unless the message is too close to the top of the window.
          setPicker(r.top > 56 ? { left, bottom: window.innerHeight - r.top + 4 } : { left, top: r.bottom + 4 })
        }}
      >
        <SmileIcon />
      </button>
      <button type="button" className="msg-action" data-testid="reply-button" aria-label="Reply" data-tip="Reply" onClick={onReply}>
        <ReplyIcon />
      </button>
      <CopyButton text={text} />
      {onResend && (
        <ActionButton testId="resend-button" label="Resend" disabled={resendBusy} onClick={onResend}>
          <ResendIcon />
        </ActionButton>
      )}
      {onFork && (
        <ActionButton testId="fork-button" label="Fork" disabled={forkBusy} onClick={onFork}>
          <ForkIcon />
        </ActionButton>
      )}
      {onXray && (
        <ActionButton testId="xray-button" label="Turn X-ray" onClick={onXray}>
          <XrayIcon />
        </ActionButton>
      )}
      {onExport && (
        <ActionButton testId="export-button" label="Export reply" onClick={onExport}>
          <ExportIcon />
        </ActionButton>
      )}
      {onSendToBoard && <SendToBoardButton onSendToBoard={onSendToBoard} />}
      {remind && <RemindControl text={text} remind={remind} onOpenChange={setRemindOpen} />}
      <ActionButton testId="mark-unread-button" label="Mark unread" onClick={onMarkUnread}>
        <UnreadIcon />
      </ActionButton>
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
