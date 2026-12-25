import { useEffect, useRef, useState } from 'react'
import type { LineageFile } from '@zumibot/shared/lineage'
import { api } from '../api'
import { currentLine, lineagePath, retainedLine, turnEnded } from '../state/lineage'
import type { SidePanelState } from '../state/sidePanelStore'

export function useLineage(chatId: string, running: boolean, focus: SidePanelState['linesFocus']) {
  const [files, setFiles] = useState<{ paths: string[]; cut: boolean; root: string } | null>(null)
  const [path, setPath] = useState('')
  const [file, setFile] = useState<LineageFile | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [revision, setRevision] = useState(0)
  const [picked, setPicked] = useState<number | null>(null)
  const [cursor, setCursor] = useState(0)
  const [scrollTo, setScrollTo] = useState<{ line: number; n: number } | null>(null)
  const previousRunning = useRef(running)
  const current = useRef({ file, picked, cursor })
  current.current = { file, picked, cursor }
  const appliedFocus = useRef<number | null>(null)
  useEffect(() => {
    if (turnEnded(previousRunning.current, running)) setRevision((r) => r + 1)
    previousRunning.current = running
  }, [running])
  useEffect(() => {
    let active = true
    api.lineage.files(chatId).then(
      (answer) => {
        if (active) setFiles(answer)
      },
      () => {
        if (active) setError("Couldn't load files")
      }
    )
    return () => {
      active = false
    }
  }, [chatId, revision])
  const root = files?.root
  useEffect(() => {
    if (!root || focus?.chatId !== chatId || !focus.path) return
    const requested = lineagePath(focus.path, root)
    if (requested === null) {
      setPath('')
      setError('This file is outside the checkout.')
    } else {
      setError('')
      setPath(requested)
    }
  }, [chatId, root, focus])
  useEffect(() => {
    if (!path) return
    let active = true
    setError('')
    setLoading(true)
    api.lineage.file(chatId, path).then(
      (answer) => {
        if (!active) return
        const old = current.current
        const requested = focus?.chatId === chatId && root && lineagePath(focus.path, root) === path && appliedFocus.current !== focus.n
        let line = old.file?.path === path ? retainedLine(old.file.text, answer.text, old.picked) : null
        let nextCursor = old.file?.path === path ? (retainedLine(old.file.text, answer.text, old.cursor) ?? 0) : 0
        if (requested) {
          line = currentLine(answer.text, focus.line, focus.text)
          nextCursor = line ?? 0
          appliedFocus.current = focus.n
          setScrollTo((prev) => ({ line: nextCursor, n: (prev?.n ?? 0) + 1 }))
        }
        setFile(answer)
        setPicked(line)
        setCursor(nextCursor)
        setLoading(false)
      },
      (e: unknown) => {
        if (active) {
          setLoading(false)
          setError(e instanceof Error ? e.message : "Couldn't load this file")
        }
      }
    )
    return () => {
      active = false
    }
  }, [chatId, path, revision, focus, root])
  return {
    files,
    path,
    setPath,
    file: file?.path === path ? file : null,
    error,
    loading,
    picked,
    setPicked,
    cursor,
    setCursor,
    scrollTo,
    refresh: () => setRevision((r) => r + 1)
  }
}
