import { useEffect, useLayoutEffect, useRef, useState, type DragEvent as ReactDragEvent } from 'react'
import { createPortal } from 'react-dom'
import { EditorContent, useEditor, type Editor, type UseEditorOptions } from '@tiptap/react'
import { Extension } from '@tiptap/core'
import { Document } from '@tiptap/extension-document'
import { Paragraph } from '@tiptap/extension-paragraph'
import { Text } from '@tiptap/extension-text'
import { Placeholder, UndoRedo } from '@tiptap/extensions'
import { Slice } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'
import { ATTACH_MAX_BYTES, stageErrors } from '@zumibot/shared/attachments'
import { TODO_COMMENT_FILES_MAX, TODO_COMMENT_MAX } from '@zumibot/shared/todos'
import type { AgentSummary, StageResult } from '@zumibot/shared/types'
import { api } from '../api'
import { errorMessage } from '../errors'
import { coarsePointer } from '../media'
import { CommentCommandHighlight, MentionHighlight } from '../composerExtensions'
import { commentCommandOptions, commentSlashQuery } from '../state/commandInput'
import { COMMENT_TOO_MANY, canPostComment, commentImages, popPlace, type PopPlace } from '../state/commentBox'
import {
  addStaging,
  draftFileName,
  emptyDraftFiles,
  readyIds,
  removeFile,
  settle,
  type DraftFiles,
  type FileOrigin
} from '../state/draftFiles'
import { forgetPreview, rememberPreview } from '../state/localPreviews'
import { DraftAttachments } from './Attachments'
import { mentionOptionName, mentionOptions, mentionQuery } from '../state/mentionInput'
import { docToPrompt, promptToDoc, type DocNode } from '../state/promptFields'
import { CommandMenu } from './CommandMenu'
import { MentionMenu } from './MentionMenu'
import { isMac } from './WorkflowMenu'

interface Props {
  /** The agents an `@` lists; each one mentioned answers under the comment, and `/` lists the mentioned ones' commands. */
  members: AgentSummary[]
  busy: boolean
  placeholder: string
  label: string
  submitLabel: string
  initial?: string
  autoFocus?: boolean
  testId?: string
  /** The post button's own test id, when it is not `<testId>-post`. */
  postTestId?: string
  /** Images can be pasted, dropped or picked: staged here, their ids posted with the text. Off for an edit. */
  images?: boolean
  /** Resolves true when it was posted, so the box empties. `files`: the staged image ids (none without `images`). */
  onSubmit(text: string, files: string[]): Promise<boolean>
  onCancel?(): void
}

/** The `@word` or `/word` being typed right before the caret, as a document range. */
interface Typed {
  kind: 'mention' | 'command'
  from: number
  to: number
  query: string
}

function typedAt(state: EditorState): Typed | null {
  const { $from, empty } = state.selection
  if (!empty) return null
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼')
  const m = mentionQuery(before, before.length)
  if (m) return { kind: 'mention', from: $from.start() + m.start, to: $from.pos, query: m.query }
  const s = commentSlashQuery(before, before.length)
  return s ? { kind: 'command', from: $from.start() + s.start, to: $from.pos, query: s.query } : null
}
const sameTyped = (a: Typed | null, b: Typed | null): boolean =>
  a === b || (a !== null && b !== null && a.kind === b.kind && a.from === b.from && a.to === b.to && a.query === b.query)
const textOf = (editor: Editor): string => docToPrompt(editor.getJSON() as DocNode)

// The box holds plain paragraphs, one per line: nothing else binds Shift+Enter, so it would do nothing.
const LineBreakKey = Extension.create({
  name: 'lineBreakKey',
  addKeyboardShortcuts() {
    return { 'Shift-Enter': ({ editor }) => editor.commands.splitBlock() }
  }
})

/**
 * A card's comment box: markdown source as plain lines, with the composer's `@` list and its mention chips (an agent's
 * display name in its color while the caret is away from the handle), and a `/` list of the commands of every agent the
 * comment mentions, grouped by agent when it mentions several. Both lists float over the drawer (a portal: the drawer
 * clips what overflows it). Arrows, Enter or Tab pick, Esc closes a list first. Keys match the composer: Enter posts and
 * Shift+Enter makes a line; on a touch keyboard Enter makes a line and Ctrl or Cmd with Enter posts.
 */
export function TodoCommentBox({
  members,
  busy,
  placeholder,
  label,
  submitLabel,
  initial = '',
  autoFocus = false,
  testId = 'todo-comment',
  postTestId,
  images = false,
  onSubmit,
  onCancel
}: Props) {
  const [text, setText] = useState(initial)
  const [typed, setTyped] = useState<Typed | null>(null)
  const [focused, setFocused] = useState(autoFocus)
  const [closedAt, setClosedAt] = useState<number | null>(null)
  const [active, setActive] = useState(0)
  const field = useRef<HTMLDivElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<DraftFiles>(emptyDraftFiles)
  // Read by staging callbacks that finish after later renders: a chip removed meanwhile must not come back.
  const filesRef = useRef(files)
  const updateFiles = (fn: (d: DraftFiles) => DraftFiles): void => {
    filesRef.current = fn(filesRef.current)
    setFiles(filesRef.current)
  }
  const discard = (id: string): void => {
    forgetPreview(id)
    api.attachments.discard(id).catch(() => undefined)
  }
  const addImages = (picked: readonly File[], origin: FileOrigin): void => {
    const now = new Date()
    const jobs = commentImages(picked).map((file) => ({ file, key: crypto.randomUUID(), name: draftFileName(file, origin, now) }))
    if (jobs.length === 0) return
    const { draft, accepted } = addStaging(filesRef.current, jobs, TODO_COMMENT_FILES_MAX, COMMENT_TOO_MANY)
    updateFiles(() => draft)
    for (const job of jobs.filter((j) => accepted.includes(j.key))) {
      const stage = async (): Promise<StageResult> => {
        if (job.file.size > ATTACH_MAX_BYTES) return { ok: false, name: job.name, error: stageErrors.tooBig(job.name) }
        return api.attachments.stageBytes(job.name, new Uint8Array(await job.file.arrayBuffer()))
      }
      void stage()
        .catch((e: unknown): StageResult => ({ ok: false, name: job.name, error: errorMessage(e) }))
        .then((r) => {
          if (!filesRef.current.files.some((f) => f.key === job.key)) {
            if (r.ok) discard(r.attachment.id) // removed while it uploaded
            return
          }
          if (r.ok) rememberPreview(r.attachment, job.file)
          updateFiles((d) => settle(d, job.key, r))
        })
    }
  }
  const removeImage = (key: string): void => {
    const f = filesRef.current.files.find((x) => x.key === key)
    if (f?.status === 'ready') discard(f.attachment.id)
    updateFiles((d) => removeFile(d, key))
  }
  // A box closed with images still in it (a reply cancelled, the drawer shut) gives their staged copies back.
  useEffect(
    () => () => {
      for (const id of readyIds(filesRef.current)) discard(id)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only on unmount
    []
  )

  const options = typed?.kind === 'mention' ? mentionOptions(typed.query, members, false) : []
  const commands = typed?.kind === 'command' ? commentCommandOptions(typed.query, text, members) : []
  const count = typed?.kind === 'mention' ? options.length : commands.length
  const open = focused && typed !== null && closedAt !== typed.from && count > 0
  const at = Math.min(active, count - 1)
  const grouped = new Set(commands.map((o) => o.agent.name)).size > 1

  const replaceTyped = (insert: string): void => {
    if (!editor || !typed) return
    const { from, to } = typed
    editor
      .chain()
      .focus()
      .command(({ tr }) => {
        tr.insertText(insert, from, to)
        return true
      })
      .run()
  }
  const pick = (name: string): void => replaceTyped(`@${name} `)
  const pickCommand = (name: string): void => replaceTyped(`/${name} `)
  const pickAt = (i: number): void => {
    if (typed?.kind === 'mention') pick(mentionOptionName(options[i]!))
    else pickCommand(commands[i]!.command.name)
  }
  const post = async (): Promise<void> => {
    if (!editor || busy) return
    const value = textOf(editor)
    if (!canPostComment(value, filesRef.current)) return
    const ids = readyIds(filesRef.current)
    if (await onSubmit(value, ids)) {
      editor.commands.setContent(promptToDoc('', false))
      // Posted: the ids belong to the comment now (its sending copy still shows their previews, and drops them).
      updateFiles(() => emptyDraftFiles)
    }
  }

  const onKeyDown = (e: KeyboardEvent): boolean => {
    if (e.isComposing) return false
    if (open && typed) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        setActive((at + (e.key === 'ArrowDown' ? 1 : count - 1)) % count)
        return true
      }
      if ((e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') {
        pickAt(at)
        return true
      }
      if (e.key === 'Escape') {
        e.stopPropagation() // the drawer closes on Esc: the list goes first
        setClosedAt(typed.from)
        return true
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && (e.metaKey || e.ctrlKey || !coarsePointer())) {
      void post()
      return true
    }
    if (e.key === 'Escape' && onCancel) {
      e.stopPropagation()
      onCancel()
      return true
    }
    return false
  }

  // The editor is made once; its handlers and props reach the latest render through this.
  const latest = useRef({ onKeyDown, placeholder, members, images, addImages })
  latest.current = { onKeyDown, placeholder, members, images, addImages }
  // Pasted or dropped images are staged, not put in the text; a paste or drop without images is the editor's.
  const takeImages = (list: FileList | null | undefined, origin: FileOrigin): boolean => {
    const { images: on, addImages: add } = latest.current
    const picked = commentImages([...(list ?? [])])
    if (!on || picked.length === 0) return false
    add(picked, origin)
    return true
  }

  const [editorOptions] = useState<UseEditorOptions>(() => ({
    extensions: [
      Document,
      Paragraph,
      Text,
      UndoRedo,
      LineBreakKey,
      Placeholder.configure({ placeholder: () => latest.current.placeholder, showOnlyWhenEditable: false }),
      MentionHighlight.configure({ members: () => latest.current.members, everyone: () => false }),
      CommentCommandHighlight.configure({ members: () => latest.current.members })
    ],
    content: promptToDoc(initial, false),
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: 'field composer-input todo-comment-input',
        'data-testid': `${testId}-input`,
        'aria-label': label,
        'aria-multiline': 'true',
        role: 'textbox'
      },
      handleKeyDown: (_v, e) => latest.current.onKeyDown(e),
      handlePaste: (_v, e) => takeImages(e.clipboardData?.files, 'paste'),
      handleDrop: (_v, e) => takeImages((e as DragEvent).dataTransfer?.files, 'drop'),
      // A comment is markdown source: pasted text stays lines, never rich HTML.
      clipboardTextParser: (pasted, _ctx, _plain, view) =>
        Slice.maxOpen(view.state.schema.nodeFromJSON(promptToDoc(pasted.replace(/\r\n?/g, '\n'), false)).content),
      clipboardTextSerializer: (slice) => slice.content.textBetween(0, slice.content.size, '\n'),
      // The stored comment has a cap; typing past it is refused, as the textarea's maxLength did.
      handleTextInput: (view, _from, _to, input) => docToPrompt(view.state.doc.toJSON() as DocNode).length + input.length > TODO_COMMENT_MAX
    },
    onUpdate: ({ editor: ed }) => {
      setText(textOf(ed))
      setActive(0)
      if (typedAt(ed.state) === null) setClosedAt(null)
    },
    onTransaction: ({ editor: ed }) => {
      const next = typedAt(ed.state)
      setTyped((q) => (sameTyped(q, next) ? q : next))
    },
    onFocus: () => setFocused(true),
    onBlur: () => setFocused(false)
  }))
  const editor = useEditor(editorOptions)

  // Mention colors and names live outside the document: a no-op transaction repaints them when the agents change.
  useEffect(() => {
    if (editor && !editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta('commentMembers', true))
  }, [editor, members])

  // Measured before paint, and again as anything scrolls under an open list or the window resizes.
  const [place, setPlace] = useState<PopPlace | null>(null)
  useLayoutEffect(() => {
    if (!open) {
      setPlace(null)
      return
    }
    const measure = (): void => {
      const r = field.current?.getBoundingClientRect()
      if (r) setPlace(popPlace(r, window.innerHeight))
    }
    measure()
    window.addEventListener('scroll', measure, true)
    window.addEventListener('resize', measure)
    return () => {
      window.removeEventListener('scroll', measure, true)
      window.removeEventListener('resize', measure)
    }
  }, [open, text])

  const menu =
    open &&
    place &&
    createPortal(
      <div
        className="todo-comment-pop"
        data-testid={`${testId}-pop`}
        style={{ left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }}
      >
        {typed?.kind === 'mention' ? (
          <MentionMenu options={options} members={members} active={at} onActive={setActive} onPick={pick} />
        ) : (
          <CommandMenu
            options={commands}
            grouped={grouped}
            active={at}
            onActive={setActive}
            onPick={(o) => {
              if (!('builtin' in o)) pickCommand(o.command.name)
            }}
          />
        )}
      </div>,
      document.body
    )

  return (
    <form
      className="todo-comment-form"
      data-testid={`${testId}-form`}
      onSubmit={(e) => {
        e.preventDefault()
        void post()
      }}
      {...(images
        ? {
            onDragOver: (e: ReactDragEvent) => {
              if (e.dataTransfer.types.includes('Files')) e.preventDefault()
            },
            onDrop: (e: ReactDragEvent) => {
              if (takeImages(e.dataTransfer.files, 'drop')) e.preventDefault()
            }
          }
        : {})}
    >
      <div className="todo-comment-field" ref={field}>
        <EditorContent editor={editor} />
      </div>
      {images && files.files.length > 0 && (
        <div className="todo-comment-files" data-testid={`${testId}-files`}>
          <DraftAttachments files={files.files} onRemove={removeImage} />
        </div>
      )}
      {images && files.error && (
        <p className="todo-comment-file-error" role="alert" data-testid={`${testId}-file-error`}>
          {files.error}
        </p>
      )}
      {menu}
      <div className="todo-card-buttons todo-comment-bar">
        <span className="todo-comment-tip">
          @ to ask an agent · Markdown · {coarsePointer() ? `${isMac() ? '⌘↵' : 'Ctrl+↵'} to send` : '↵ to send · ⇧↵ new line'}
        </span>
        {images && (
          <>
            <input
              ref={picker}
              type="file"
              accept="image/*"
              multiple
              hidden
              data-testid={`${testId}-file-input`}
              onChange={(e) => {
                const picked = [...(e.target.files ?? [])]
                e.target.value = '' // the same image can be picked again
                addImages(picked, 'pick')
              }}
            />
            <button
              type="button"
              className="btn small icon todo-comment-attach"
              data-testid={`${testId}-attach`}
              aria-label="Add images"
              data-tip="Add images (or paste or drop them)"
              disabled={busy || files.files.length >= TODO_COMMENT_FILES_MAX}
              onClick={() => picker.current?.click()}
            >
              <svg viewBox="0 0 16 16" aria-hidden="true">
                <rect x="2.5" y="3" width="11" height="10" rx="1.5" fill="none" stroke="currentColor" strokeWidth="1.2" />
                <circle cx="6" cy="6.5" r="1" fill="currentColor" />
                <path d="M3 11.5l3-3 2.2 2.2 1.6-1.6 3.2 3" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
              </svg>
            </button>
          </>
        )}
        {onCancel && (
          <button type="button" className="btn small" onClick={onCancel}>
            Cancel
          </button>
        )}
        <button
          type="submit"
          className="btn small primary"
          data-testid={postTestId ?? `${testId}-post`}
          disabled={busy || !canPostComment(text, files)}
        >
          {submitLabel}
        </button>
      </div>
    </form>
  )
}
