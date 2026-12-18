// A small markdown reader for the website widget. It returns pure data, never HTML: the widget builds every element itself and sets
// every value with textContent, so nothing an agent writes can become markup. Agent text has no size limit, so every scan here is
// linear or capped (no backtracking regex on a whole line, no unbounded search per opener).

export type Inline =
  | { kind: 'text'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'br' }
  | { kind: 'strong' | 'em' | 'del'; children: Inline[] }
  | { kind: 'link'; href: string; children: Inline[] }

export type Align = 'left' | 'center' | 'right' | null

export type Block =
  | { kind: 'p'; children: Inline[] }
  | { kind: 'h'; level: number; children: Inline[] }
  | { kind: 'pre'; value: string }
  | { kind: 'quote'; children: Block[] }
  | { kind: 'list'; ordered: boolean; start: number; items: Block[][] }
  | { kind: 'table'; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { kind: 'hr' }

/** Only http(s): the one scheme a link in a visitor's page may have. */
export function isHttpUrl(s: string): boolean {
  try {
    const p = new URL(s).protocol
    return p === 'http:' || p === 'https:'
  } catch {
    return false
  }
}

// Nesting past this (quotes in lists in quotes...) is read as plain text: bounds the recursion on hostile input.
const MAX_DEPTH = 6
// A link label or target longer than this is not a link: bounds the scan from each `[`.
const MAX_LINK = 2000

// ---------------------------------------------------------------- inline

// A bare URL; trailing punctuation is trimmed after, so "(see https://x.y/z)." links only the address.
const URL_RE = /https?:\/\/[^\s<>"'`]+/y
const TRAIL_PUNCT = '.,;:!?]}*'
const ESCAPABLE = '\\`*_{}[]()#+-.!|~<>"\''

/**
 * Drops sentence punctuation from the end of a matched URL, keeping a `)` that closes a `(` inside it (Wikipedia-style
 * addresses). A backwards loop with the counts taken once: a regex on a long run is quadratic.
 */
function trimUrl(url: string): string {
  let open = 0
  let close = 0
  for (let i = 0; i < url.length; i++) {
    if (url[i] === '(') open++
    else if (url[i] === ')') close++
  }
  let end = url.length
  while (end > 0) {
    const c = url[end - 1]
    if (c === ')') {
      if (close <= open) break
      close--
    } else if (!TRAIL_PUNCT.includes(c)) break
    end--
  }
  return url.slice(0, end)
}

const isSpace = (c: string | undefined): boolean => c === undefined || c === ' ' || c === '\t' || c === '\n'
const isWord = (c: string | undefined): boolean => c !== undefined && /[\p{L}\p{N}]/u.test(c)

const EMPHASIS: Array<{ token: string; kind: 'strong' | 'em' | 'del' }> = [
  { token: '**', kind: 'strong' },
  { token: '__', kind: 'strong' },
  { token: '~~', kind: 'del' },
  { token: '*', kind: 'em' },
  { token: '_', kind: 'em' }
]

/** The `]` matching each `[` (escapes skipped), found in one pass so a long run of `[` stays linear. */
function bracketPairs(s: string): Map<number, number> {
  const pairs = new Map<number, number>()
  const open: number[] = []
  for (let k = 0; k < s.length; k++) {
    const c = s[k]
    if (c === '\\') k++
    else if (c === '[') open.push(k)
    else if (c === ']') {
      const at = open.pop()
      if (at !== undefined) pairs.set(at, k)
    }
  }
  return pairs
}

/** Reads `[label](target)` at `i`; null when it is not one. */
function readLink(s: string, i: number, pairs: Map<number, number>): { label: string; href: string; end: number } | null {
  const k = pairs.get(i)
  if (k === undefined || k - i > MAX_LINK || s[k + 1] !== '(') return null
  const label = s.slice(i + 1, k)
  let j = k + 2
  while (s[j] === ' ') j++
  let href = ''
  if (s[j] === '<') {
    const close = s.indexOf('>', j)
    if (close < 0 || close - j > MAX_LINK) return null
    href = s.slice(j + 1, close)
    j = close + 1
  } else {
    let parens = 0
    const start = j
    const capJ = Math.min(s.length, j + MAX_LINK)
    for (; j < capJ; j++) {
      const c = s[j]
      if (isSpace(c)) break
      if (c === '(') parens++
      else if (c === ')') {
        if (parens === 0) break
        parens--
      }
    }
    href = s.slice(start, j)
  }
  while (s[j] === ' ') j++
  // An optional title, which the widget does not show.
  const q = s[j]
  if (q === '"' || q === "'") {
    const close = s.indexOf(q, j + 1)
    if (close < 0 || close - j > MAX_LINK) return null
    j = close + 1
    while (s[j] === ' ') j++
  }
  if (s[j] !== ')') return null
  return { label, href, end: j + 1 }
}

/** Inline markdown: code spans, bold, italic, strikethrough, links (http(s) only), bare URLs and line breaks. */
export function parseInline(s: string, depth = 0, inLink = false): Inline[] {
  const out: Inline[] = []
  let buf = ''
  const flush = (): void => {
    if (buf) out.push({ kind: 'text', value: buf })
    buf = ''
  }
  // token -> the first position from which no valid closer exists: later openers of that token need not search again.
  const noCloser = new Map<string, number>()
  let pairs: Map<number, number> | undefined
  let noGt = false
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (c === '\\' && i + 1 < s.length && ESCAPABLE.includes(s[i + 1])) {
      buf += s[i + 1]
      i += 2
      continue
    }
    if (c === '\n') {
      buf = buf.trimEnd()
      flush()
      out.push({ kind: 'br' })
      i++
      continue
    }
    if (c === '`') {
      let run = 1
      while (s[i + run] === '`') run++
      const fence = '`'.repeat(run)
      const key = fence
      let close = -1
      if ((noCloser.get(key) ?? Infinity) > i) {
        let from = i + run
        while ((from = s.indexOf(fence, from)) >= 0) {
          if (s[from + run] !== '`') {
            close = from
            break
          }
          while (s[from] === '`') from++
        }
        if (close < 0) noCloser.set(key, i)
      }
      if (close < 0) {
        buf += fence
        i += run
        continue
      }
      let value = s.slice(i + run, close).replace(/\n/g, ' ')
      if (value.length > 1 && value.startsWith(' ') && value.endsWith(' ') && value.trim() !== '') value = value.slice(1, -1)
      flush()
      out.push({ kind: 'code', value })
      i = close + run
      continue
    }
    if (c === '[' && !inLink) {
      pairs ??= bracketPairs(s)
      const link = readLink(s, i, pairs)
      if (link && isHttpUrl(link.href)) {
        flush()
        out.push({ kind: 'link', href: link.href, children: parseInline(link.label, depth + 1, true) })
        i = link.end
        continue
      }
    }
    if (c === '<' && !inLink && !noGt) {
      const close = s.indexOf('>', i)
      if (close < 0) noGt = true
      const inner = close > i && close - i < MAX_LINK ? s.slice(i + 1, close) : ''
      if (inner && !/\s/.test(inner) && isHttpUrl(inner)) {
        flush()
        out.push({ kind: 'link', href: inner, children: [{ kind: 'text', value: inner }] })
        i = close + 1
        continue
      }
    }
    if (c === 'h' && !inLink && !isWord(s[i - 1])) {
      URL_RE.lastIndex = i
      const m = URL_RE.exec(s)
      if (m) {
        const url = trimUrl(m[0])
        if (isHttpUrl(url)) {
          flush()
          out.push({ kind: 'link', href: url, children: [{ kind: 'text', value: url }] })
          i += url.length
          continue
        }
      }
    }
    if ((c === '*' || c === '_' || c === '~') && depth < MAX_DEPTH) {
      const hit = emphasisAt(s, i, noCloser)
      if (hit) {
        flush()
        out.push({ kind: hit.kind, children: parseInline(s.slice(i + hit.token.length, hit.close), depth + 1, inLink) })
        i = hit.close + hit.token.length
        continue
      }
    }
    buf += c
    i++
  }
  flush()
  return out
}

function emphasisAt(
  s: string,
  i: number,
  noCloser: Map<string, number>
): { kind: 'strong' | 'em' | 'del'; token: string; close: number } | null {
  for (const { token, kind } of EMPHASIS) {
    if (!s.startsWith(token, i)) continue
    const len = token.length
    const ch = token[0]
    const after = s[i + len]
    if (isSpace(after)) continue
    // `***x***` is strong around em; a single token next to its own char is part of a longer run.
    if (after === ch && (len === 1 || isSpace(s[i + len + 1]))) continue
    // Intraword `_` (snake_case) is never emphasis.
    if (ch === '_' && isWord(s[i - 1])) return null
    if ((noCloser.get(token) ?? Infinity) <= i) continue
    let from = i + len + 1
    let close = -1
    while ((from = s.indexOf(token, from)) >= 0) {
      let j = from
      // In a run of the delimiter, close on its last `len` chars, so `***x***` closes strong outside em.
      let runEnd = j
      while (s[runEnd] === ch) runEnd++
      if (len === 1 && runEnd - j > 1) {
        from = runEnd
        continue
      }
      j = runEnd - len
      if (!isSpace(s[j - 1]) && !(ch === '_' && isWord(s[j + len])) && j > i + len) {
        close = j
        break
      }
      from = runEnd
    }
    if (close < 0) {
      noCloser.set(token, Math.min(noCloser.get(token) ?? Infinity, i))
      continue
    }
    return { kind, token, close }
  }
  return null
}

// ---------------------------------------------------------------- blocks

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]|$)/
const HR_RE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/
const QUOTE_RE = /^ {0,3}> ?/
const LIST_RE = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)/
const DELIM_CELL = /^:?-+:?$/

const isBlank = (line: string): boolean => line.trim() === ''

function fenceOf(line: string): { char: string; len: number } | null {
  const m = FENCE_RE.exec(line)
  if (!m) return null
  // A backtick fence's info string has no backticks (else it is inline code on one line).
  if (m[1][0] === '`' && m[2].includes('`')) return null
  return { char: m[1][0], len: m[1].length }
}

/** Splits a table row on `|`, not one escaped or inside a code span. */
function splitRow(line: string): string[] {
  let t = line.trim()
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|') && !t.endsWith('\\|')) t = t.slice(0, -1)
  const cells: string[] = []
  let cur = ''
  let inCode = false
  for (let i = 0; i < t.length; i++) {
    const c = t[i]
    if (c === '\\' && t[i + 1] === '|') {
      cur += '|'
      i++
    } else if (c === '`') {
      inCode = !inCode
      cur += c
    } else if (c === '|' && !inCode) {
      cells.push(cur.trim())
      cur = ''
    } else cur += c
  }
  cells.push(cur.trim())
  return cells
}

function delimRow(line: string): Align[] | null {
  if (!line.includes('-')) return null
  const cells = splitRow(line)
  if (!cells.every((c) => DELIM_CELL.test(c))) return null
  return cells.map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : null))
}

function tableAt(lines: string[], i: number): Align[] | null {
  if (!lines[i].includes('|') || i + 1 >= lines.length) return null
  const align = delimRow(lines[i + 1])
  if (!align || splitRow(lines[i]).length !== align.length) return null
  return align
}

interface ListMark {
  indent: number
  ordered: boolean
  start: number
  // `-`, `*`, `+`, or the `.`/`)` after the number: a different one starts a new list.
  sign: string
  // Where the item's content starts: continuation lines indented this far belong to it.
  width: number
  rest: string
}

function listMark(line: string): ListMark | null {
  if (HR_RE.test(line)) return null
  const m = LIST_RE.exec(line)
  if (!m) return null
  const marker = m[2]
  const ordered = /\d/.test(marker[0])
  const gap = m[3].length
  const rest = line.slice(m[0].length)
  return {
    indent: m[1].length,
    ordered,
    start: ordered ? Number.parseInt(marker, 10) : 1,
    sign: ordered ? marker[marker.length - 1] : marker,
    // A blank item or a gap over 4 means the content starts one space after the marker.
    width: m[1].length + marker.length + (gap === 0 || gap > 4 || rest === '' ? 1 : gap),
    rest
  }
}

/** Does this line start a block that ends a paragraph? */
function interrupts(lines: string[], i: number): boolean {
  const line = lines[i]
  if (HEADING_RE.test(line) || fenceOf(line) || HR_RE.test(line) || QUOTE_RE.test(line) || tableAt(lines, i)) return true
  const mark = listMark(line)
  // Only a list that has content, and an ordered one only from 1, breaks a paragraph ("2023. was a year" stays text).
  return mark !== null && mark.rest.trim() !== '' && (!mark.ordered || mark.start === 1)
}

const expandTabs = (line: string): string => line.replace(/^\t+/, (t) => '    '.repeat(t.length))

/** Strips up to `n` leading spaces. */
function dedent(line: string, n: number): string {
  let k = 0
  while (k < n && line[k] === ' ') k++
  return line.slice(k)
}

function parseBlocks(lines: string[], depth: number): Block[] {
  const out: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (isBlank(line)) {
      i++
      continue
    }

    const fence = fenceOf(line)
    if (fence) {
      const indent = line.length - line.trimStart().length
      const body: string[] = []
      i++
      // An unclosed fence runs to the end, as in CommonMark.
      while (i < lines.length) {
        const close = fenceOf(lines[i])
        if (close && close.char === fence.char && close.len >= fence.len && lines[i].trim().length === close.len) {
          i++
          break
        }
        body.push(dedent(lines[i], indent))
        i++
      }
      out.push({ kind: 'pre', value: body.join('\n') })
      continue
    }

    const heading = HEADING_RE.exec(line)
    if (heading) {
      // A closing run of `#` after a space is dropped ("## Title ##").
      const text = line
        .slice(heading[0].length)
        .trim()
        .replace(/(?:^|[ \t])#+$/, '')
        .trim()
      out.push({ kind: 'h', level: heading[1].length, children: parseInline(text) })
      i++
      continue
    }

    if (HR_RE.test(line)) {
      out.push({ kind: 'hr' })
      i++
      continue
    }

    if (QUOTE_RE.test(line) && depth < MAX_DEPTH) {
      const body: string[] = []
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        body.push(lines[i].replace(QUOTE_RE, ''))
        i++
      }
      out.push({ kind: 'quote', children: parseBlocks(body, depth + 1) })
      continue
    }

    const align = tableAt(lines, i)
    if (align) {
      const width = align.length
      const fit = (cells: string[]): Inline[][] => {
        const row = cells.slice(0, width)
        while (row.length < width) row.push('')
        return row.map((cell) => parseInline(cell))
      }
      const head = fit(splitRow(line))
      const rows: Inline[][][] = []
      i += 2
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|')) {
        rows.push(fit(splitRow(lines[i])))
        i++
      }
      out.push({ kind: 'table', align, head, rows })
      continue
    }

    const mark = listMark(line)
    if (mark && depth < MAX_DEPTH) {
      const list: Block & { kind: 'list' } = { kind: 'list', ordered: mark.ordered, start: mark.start, items: [] }
      let cur: ListMark | null = mark
      while (cur) {
        const body: string[] = [cur.rest]
        const width = cur.width
        i++
        let next: ListMark | null = null
        while (i < lines.length) {
          const l = lines[i]
          if (isBlank(l)) {
            // A blank line keeps the item open only if the next text is indented into it.
            let k = i + 1
            while (k < lines.length && isBlank(lines[k])) k++
            if (k < lines.length && lines[k].length - lines[k].trimStart().length >= width) {
              while (i < k) (body.push(''), i++)
              continue
            }
            const after = k < lines.length ? listMark(lines[k]) : null
            if (after && after.indent < width && after.ordered === mark.ordered && after.sign === mark.sign) {
              i = k
              next = after
            }
            break
          }
          const indent = l.length - l.trimStart().length
          if (indent >= width) {
            body.push(dedent(l, width))
            i++
            continue
          }
          const m2 = listMark(l)
          if (m2) {
            if (m2.ordered === mark.ordered && m2.sign === mark.sign) next = m2
            break
          }
          // A lazy line: plain text right after the item's text carries on its paragraph.
          if (!isBlank(body[body.length - 1] ?? '') && !interrupts(lines, i)) {
            body.push(l.trimStart())
            i++
            continue
          }
          break
        }
        list.items.push(parseBlocks(body, depth + 1))
        cur = next
      }
      out.push(list)
      continue
    }

    const para: string[] = [line.trim()]
    i++
    while (i < lines.length && !isBlank(lines[i]) && !interrupts(lines, i)) {
      para.push(lines[i].trim())
      i++
    }
    out.push({ kind: 'p', children: parseInline(para.join('\n')) })
  }
  return out
}

/** Reads agent text as markdown: paragraphs, headings, lists, quotes, code, tables and rules, with inline formatting. */
export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map(expandTabs)
  return parseBlocks(lines, 0)
}
