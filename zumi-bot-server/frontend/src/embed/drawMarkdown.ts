// Builds the DOM for parsed markdown. Every element is made here by tag name and every value goes in as a text node: nothing the
// agent writes is ever read as HTML. Links are http(s) only, checked again here, and open in a new tab without an opener.
import { isHttpUrl, type Block, type Inline } from './renderText'

function drawInline(parent: HTMLElement, nodes: Inline[]): void {
  for (const n of nodes) {
    if (n.kind === 'text') parent.append(document.createTextNode(n.value))
    else if (n.kind === 'br') parent.append(document.createElement('br'))
    else if (n.kind === 'code') {
      const code = document.createElement('code')
      code.textContent = n.value
      parent.append(code)
    } else if (n.kind === 'link') {
      if (!isHttpUrl(n.href)) {
        drawInline(parent, n.children)
        continue
      }
      const a = document.createElement('a')
      a.href = n.href
      a.target = '_blank'
      a.rel = 'noopener nofollow'
      drawInline(a, n.children)
      parent.append(a)
    } else {
      const e = document.createElement(n.kind === 'strong' ? 'strong' : n.kind === 'em' ? 'em' : 'del')
      drawInline(e, n.children)
      parent.append(e)
    }
  }
}

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'] as const

export function drawBlocks(parent: HTMLElement, blocks: Block[]): void {
  for (const b of blocks) {
    if (b.kind === 'p') {
      const p = document.createElement('p')
      drawInline(p, b.children)
      parent.append(p)
    } else if (b.kind === 'h') {
      const h = document.createElement(HEADINGS[Math.min(Math.max(b.level, 1), 6) - 1])
      drawInline(h, b.children)
      parent.append(h)
    } else if (b.kind === 'pre') {
      const pre = document.createElement('pre')
      const code = document.createElement('code')
      code.textContent = b.value
      pre.append(code)
      parent.append(pre)
    } else if (b.kind === 'quote') {
      const q = document.createElement('blockquote')
      drawBlocks(q, b.children)
      parent.append(q)
    } else if (b.kind === 'list') {
      const list = document.createElement(b.ordered ? 'ol' : 'ul')
      if (list instanceof HTMLOListElement && b.start !== 1) list.start = b.start
      for (const item of b.items) {
        const li = document.createElement('li')
        drawBlocks(li, item)
        list.append(li)
      }
      parent.append(list)
    } else if (b.kind === 'table') {
      // A wrapper scrolls a wide table sideways instead of stretching the bubble.
      const wrap = document.createElement('div')
      wrap.className = 'table'
      const table = document.createElement('table')
      const row = (cells: Inline[][], tag: 'th' | 'td'): HTMLTableRowElement => {
        const tr = document.createElement('tr')
        cells.forEach((cell, k) => {
          const td = document.createElement(tag)
          const align = b.align[k]
          if (align) td.style.textAlign = align
          drawInline(td, cell)
          tr.append(td)
        })
        return tr
      }
      const thead = document.createElement('thead')
      thead.append(row(b.head, 'th'))
      table.append(thead)
      if (b.rows.length > 0) {
        const tbody = document.createElement('tbody')
        for (const r of b.rows) tbody.append(row(r, 'td'))
        table.append(tbody)
      }
      wrap.append(table)
      parent.append(wrap)
    } else parent.append(document.createElement('hr'))
  }
}
