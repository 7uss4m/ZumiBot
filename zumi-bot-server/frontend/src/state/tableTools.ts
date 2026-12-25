import { Children, isValidElement, type ReactNode } from 'react'

type CellProps = { children?: ReactNode; alt?: string; name?: string; className?: string; node?: { tagName?: string } }

// KaTeX renders math twice (MathML and HTML); its TeX source in the <annotation> is the one readable copy.
function annotation(node: ReactNode): string | null {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<CellProps>(child)) continue
    if (child.type === 'annotation') return cellText(child.props.children)
    const found = annotation(child.props.children)
    if (found !== null) return found
  }
  return null
}

/** A cell's text as the reader sees it, for filter, sort and export. */
export function cellText(node: ReactNode): string {
  return Children.toArray(node)
    .map((child): string => {
      if (!isValidElement<CellProps>(child)) return String(child)
      if (child.type === 'br') return '\n'
      // @mention and /command carry their name as a prop, not as children; react-markdown hands their hast node along.
      const tag = child.props.node?.tagName ?? child.type
      if (tag === 'mention') return child.props.name ? '@' + child.props.name : ''
      if (tag === 'command') return child.props.name ? '/' + child.props.name : ''
      if (/(^|\s)katex(\s|$)/.test(child.props.className ?? '')) return annotation(child.props.children) ?? ''
      return child.props.alt ?? cellText(child.props.children)
    })
    .join('')
}

export function plainNumber(text: string): number | null {
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) return null
  const n = Number(text.replaceAll(',', ''))
  return Number.isFinite(n) ? n : null
}

function comparable(text: string): number | null {
  const value = text
    .trim()
    .replace(/^([+-]?)[\$€£¥]/, '$1')
    .replace(/%$/, '')
  const n = plainNumber(value)
  if (n !== null) return n
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = Date.parse(value)
    if (Number.isFinite(date) && new Date(date).toISOString().slice(0, 10) === value) return date
  }
  return null
}

export type TableSort = { column: number; direction: 'ascending' | 'descending' } | null
export function nextSort(sort: TableSort, column: number): TableSort {
  return sort?.column !== column
    ? { column, direction: 'ascending' }
    : sort.direction === 'ascending'
      ? { column, direction: 'descending' }
      : null
}

export function visibleRows(rows: string[][], filter: string, sort: TableSort): number[] {
  const query = filter.toLocaleLowerCase()
  const indices = rows.flatMap((row, i) => (row.some((cell) => cell.toLocaleLowerCase().includes(query)) ? [i] : []))
  if (!sort) return indices
  return indices.sort((a, b) => {
    const left = (rows[a][sort.column] ?? '').trim()
    const right = (rows[b][sort.column] ?? '').trim()
    if (!left || !right) return left ? -1 : right ? 1 : a - b
    const x = comparable(left),
      y = comparable(right)
    // Numbers before text in a mixed column, so the order stays consistent whichever pair is compared.
    const result =
      x !== null && y !== null
        ? x - y
        : x !== null
          ? -1
          : y !== null
            ? 1
            : left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' })
    return (sort.direction === 'ascending' ? result : -result) || a - b
  })
}

export function tableCsv(rows: string[][]): string {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          const safe = /^[=+\-@\t\r]/.test(cell) && plainNumber(cell) === null ? "'" + cell : cell
          return /[,"\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe
        })
        .join(',')
    )
    .join('\r\n')
}

export function tableFilename(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `table-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.xlsx`
}
