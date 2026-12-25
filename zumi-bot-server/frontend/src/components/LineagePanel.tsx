import { useEffect, useMemo, useRef, useState } from 'react'
import { displayName } from '@zumibot/shared/frontmatter'
import type { AgentSummary } from '@zumibot/shared/types'
import type { LineageOrigin } from '@zumibot/shared/lineage'
import { useLineage } from '../net/useLineage'
import { agentColor } from '../state/bot'
import { quoteBlock, splitPath } from '../state/filesPanel'
import { lineageRows, unknownLineText, visibleLineagePaths, lineageDecorations } from '../state/lineage'
import { formatUsd } from '../state/usageReport'
import { languageOf, rowTokens } from '../state/syntax'
import type { SidePanelState } from '../state/sidePanelStore'
import { useHighlighter } from '../useHighlighter'
import { Lines } from './FilePreview'
import { SideBackButton } from './SidePanelMenu'

interface Props {
  chatId: string
  running: boolean
  agents: AgentSummary[]
  focus: SidePanelState['linesFocus']
  onClose(): void
  onBack(): void
  onShow(origin: LineageOrigin): void
  onAsk(origin: LineageOrigin, block: string): void
  canAsk(origin: LineageOrigin): boolean
  onQuote(block: string): void
  onExplain: ((block: string, member?: string) => void) | null
}
const ROW_HEIGHT = 21
export function LineagePanel({ chatId, running, agents, focus, onClose, onBack, onShow, onAsk, canAsk, onQuote, onExplain }: Props) {
  const { files, path, setPath, file, error, loading, picked, setPicked, cursor, setCursor, scrollTo, refresh } = useLineage(
    chatId,
    running,
    focus
  )
  const [query, setQuery] = useState('')
  const [top, setTop] = useState(0)
  const scroll = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (scrollTo && scroll.current) scroll.current.scrollTop = scrollTo.line * ROW_HEIGHT
  }, [scrollTo])
  const visiblePaths = useMemo(() => visibleLineagePaths(files?.paths ?? [], query, ''), [files, query])
  const data = useMemo(() => (file ? lineageRows(file) : null), [file])
  const highlighter = useHighlighter(file !== null)
  const tokens = useMemo(
    () =>
      data && highlighter && file ? rowTokens(data.rows, languageOf(file.path) ?? '', highlighter, { old: null, new: file.text }) : null,
    [data, highlighter, file]
  )
  const origins = useMemo(() => new Map(file?.origins.map((o) => [o.id, o]) ?? []), [file])
  const attribution = picked === null ? null : data?.lines[picked]
  const origin = attribution && 'origin' in attribution ? origins.get(attribution.origin) : null
  const colors = useMemo(
    () =>
      new Map(
        agents.flatMap((agent) => {
          const color = agentColor(agent.color)
          return color ? [[agent.name, color] as const] : []
        })
      ),
    [agents]
  )
  const decorations = useMemo(
    () => lineageDecorations(data?.lines ?? [], origins, colors, origin?.id, picked, cursor),
    [data, origins, colors, origin, picked, cursor]
  )
  const start = Math.max(0, Math.floor(top / ROW_HEIGHT) - 10)
  const rows = data?.rows.slice(start, start + 100) ?? null
  const quote = (): string =>
    quoteBlock(path, { from: (picked ?? 0) + 1, to: (picked ?? 0) + 1, old: false }, data?.rows[picked ?? 0]?.text ?? '')
  return (
    <aside className="files-panel lineage-panel" aria-label="Why this line?" data-testid="lines-panel">
      <header className="files-head">
        <SideBackButton onBack={onBack} />
        <span className="files-title">Why this line?</span>
        <button type="button" className="btn small" data-testid="lines-refresh" onClick={refresh}>
          Refresh
        </button>
        <button type="button" className="icon-btn" aria-label="Close Why this line?" data-testid="lines-close" onClick={onClose}>
          ✕
        </button>
      </header>
      {error && (
        <div className="file-note error" role="alert">
          {error}
        </div>
      )}
      {!path ? (
        <>
          <div className="search lines-search">
            <input
              className="search-input"
              aria-label="Search files"
              data-testid="lines-search"
              placeholder="Search files"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {files?.cut && <div className="file-note">Only the first 20,000 files are listed. Open the others from Files or Changes.</div>}
          {visiblePaths.more && <div className="file-note">Search to narrow the file list.</div>}
          <div className="files-list lines-list" aria-label="Files">
            {visiblePaths.paths.map((p) => {
              const { name, dir } = splitPath(p)
              return (
                <button
                  key={p}
                  type="button"
                  className="file-row"
                  data-testid="lines-file"
                  onClick={() => {
                    setTop(0)
                    setPath(p)
                  }}
                >
                  <span className="file-name">{name}</span>
                  {dir && <span className="file-dir">{dir}</span>}
                </button>
              )
            })}
            {files && !visiblePaths.paths.length && <div className="file-note">No files found</div>}
          </div>
        </>
      ) : (
        <>
          <div className="files-head lines-file-head">
            <button type="button" className="btn small" onClick={() => setPath('')}>
              Back to files
            </button>
            <span className="files-title" data-testid="lines-path">
              {path}
            </span>
          </div>
          {loading && (
            <div className="file-note" role="status">
              {file ? 'Refreshing…' : 'Loading…'}
            </div>
          )}
          {file && data && (
            <>
              <div
                className="lineage-code"
                ref={scroll}
                tabIndex={0}
                role="region"
                aria-label={`Code, line ${cursor + 1}`}
                onScroll={(e) => setTop(e.currentTarget.scrollTop)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    setPicked(cursor)
                    e.preventDefault()
                  }
                  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                    const n = Math.max(0, Math.min(data.rows.length - 1, cursor + (e.key === 'ArrowDown' ? 1 : -1)))
                    setCursor(n)
                    if (scroll.current && (n * ROW_HEIGHT < top || (n + 1) * ROW_HEIGHT > top + scroll.current.clientHeight))
                      scroll.current.scrollTop = Math.max(0, n * ROW_HEIGHT - 100)
                    e.preventDefault()
                  }
                }}
              >
                <div style={{ height: data.rows.length * ROW_HEIGHT, position: 'relative' }}>
                  <div style={{ position: 'absolute', top: start * ROW_HEIGHT, minWidth: '100%' }}>
                    <Lines
                      rows={rows}
                      status="loading"
                      shown={path}
                      view="new"
                      member={undefined}
                      onQuote={onQuote}
                      onExplain={onExplain}
                      tokens={tokens?.slice(start, start + 100)}
                      lang={languageOf(path)}
                      decorations={decorations}
                      onPickLine={(line) => {
                        setPicked(line - 1)
                        setCursor(line - 1)
                      }}
                    />
                  </div>
                </div>
              </div>
              {file.missingCopies > 0 && (
                <div className="file-note">
                  {file.missingCopies === 1 ? '1 edit has no saved copy' : `${file.missingCopies} edits have no saved copy`}
                </div>
              )}
              {attribution && (
                <section className="lineage-card" aria-label="Line origin" data-testid="lines-card">
                  {origin ? (
                    <>
                      <span className="files-title">
                        {displayName(origin.agent)}
                        {origin.subagent ? ` · ${displayName(origin.subagent)}` : ''}
                      </span>
                      <div className="file-note">
                        {origin.title}
                        {origin.archived ? ' · Archived' : ''} · {new Date(origin.ts).toLocaleString()}
                      </div>
                      {origin.model && <div className="file-note">{origin.model}</div>}
                      <span className="files-title">Prompt</span>
                      <div className="file-note lineage-prompt">{origin.prompt || 'Prompt not recorded'}</div>
                      {origin.prompt.length > 240 && (
                        <details>
                          <summary>Full prompt</summary>
                          <div className="file-note">{origin.prompt}</div>
                        </details>
                      )}
                      <div className="file-note">
                        {origin.cost === null ? 'Cost not recorded' : `This reply cost ${formatUsd(origin.cost)}`}
                      </div>
                      {'match' in attribution && attribution.match === 'matched' && (
                        <div className="file-note">Matched by its text: the file also changed outside this chat.</div>
                      )}
                      <div className="lineage-actions">
                        <button type="button" className="btn small" data-testid="lines-show" onClick={() => onShow(origin)}>
                          Show in chat
                        </button>
                        {canAsk(origin) && (
                          <button type="button" className="btn small" data-testid="lines-ask" onClick={() => onAsk(origin, quote())}>
                            Ask {displayName(origin.agent)}
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="files-title">Unknown</span>
                      <div className="file-note">
                        {'unknown' in attribution ? unknownLineText[attribution.unknown] : unknownLineText.noRecord}
                      </div>
                    </>
                  )}
                </section>
              )}
            </>
          )}
        </>
      )}
    </aside>
  )
}
