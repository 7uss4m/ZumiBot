import { Children, cloneElement, isValidElement, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'
import type { ExtraProps } from 'react-markdown'
import { cellText, nextSort, tableCsv, tableFilename, visibleRows, type TableSort } from '../state/tableTools'
import { tableXlsx } from '../state/xlsx'
import { CopyCodeButton } from './CodeBlock'

type Element = ReactElement<{ children?: ReactNode }>
function elements(children: ReactNode): Element[] {
  return Children.toArray(children).filter(isValidElement) as Element[]
}

export function MarkdownTable({ node: _node, children, ...props }: ComponentProps<'table'> & ExtraProps) {
  const [sort, setSort] = useState<TableSort>(null)
  const [filter, setFilter] = useState('')
  const sections = elements(children)
  const head = sections.find((s) => s.type === 'thead')
  const body = sections.find((s) => s.type === 'tbody')
  const headerRow = elements(head?.props.children)[0]
  const headers = elements(headerRow?.props.children)
  const rows = elements(body?.props.children)
  const text = rows.map((row) => elements(row.props.children).map((cell) => cellText(cell.props.children)))
  if (!head || !body || !headerRow || rows.length < 2) return <table {...props}>{children}</table>
  const indices = visibleRows(text, filter, sort)
  // Filtered-out rows collapse instead of unmounting, so column widths (and the reply bubble) hold still while typing.
  const order = filter ? visibleRows(text, '', sort) : indices
  const shown = new Set(indices)
  const exported = [headers.map((cell) => cellText(cell.props.children)), ...indices.map((i) => text[i])]
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([tableXlsx(exported)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
    )
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = tableFilename(new Date())
    document.body.append(anchor)
    anchor.click()
    anchor.remove()
    // Give the browser time to start reading the download before releasing it.
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <div className="markdown-table-block">
      <div className="table-tools">
        {rows.length > 5 && (
          <label className="table-search">
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="M10.5 10.5 14 14" />
            </svg>
            <input
              data-testid="table-filter"
              aria-label="Filter table"
              placeholder="Filter rows"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && filter) {
                  e.stopPropagation()
                  setFilter('')
                }
              }}
            />
            {filter && (
              <button type="button" className="table-search-clear" aria-label="Clear filter" onClick={() => setFilter('')}>
                ×
              </button>
            )}
          </label>
        )}
        {filter && (
          <span role="status">
            {indices.length} of {rows.length} rows
          </span>
        )}
        <CopyCodeButton text={() => tableCsv(exported)} label="Copy CSV" testId="table-copy-csv" />
        <button
          type="button"
          data-testid="table-download-xlsx"
          aria-label="Download Excel spreadsheet"
          data-tip="Download .xlsx"
          onClick={download}
        >
          .xlsx ↓
        </button>
      </div>
      <div className="table-scroll">
        <table {...props}>
          {cloneElement(
            head,
            {},
            cloneElement(
              headerRow,
              {},
              headers.map((cell, column) =>
                cloneElement(
                  cell as ReactElement<ComponentProps<'th'>>,
                  {
                    key: column,
                    'aria-sort': sort?.column === column ? sort.direction : 'none'
                  },
                  <button type="button" data-tip="Sort column" onClick={() => setSort(nextSort(sort, column))}>
                    {cell.props.children}
                    {sort?.column === column ? (sort.direction === 'ascending' ? ' ↑' : ' ↓') : ''}
                  </button>
                )
              )
            )
          )}
          {cloneElement(
            body,
            {},
            order.map((i) =>
              cloneElement(
                rows[i] as ReactElement<ComponentProps<'tr'>>,
                shown.has(i) ? { key: i } : { key: i, className: 'table-row-filtered', 'aria-hidden': true }
              )
            )
          )}
        </table>
      </div>
    </div>
  )
}
