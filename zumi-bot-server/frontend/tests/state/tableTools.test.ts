import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Markdown } from '../../src/components/Markdown'
import { cellText, nextSort, plainNumber, tableCsv, tableFilename, visibleRows } from '../../src/state/tableTools'
import { crc32, tableXlsx, xlsxCell } from '../../src/state/xlsx'

describe('table tools', () => {
  it('sorts stably, keeps blanks last, filters and restores original order', () => {
    const rows = [['$1,200'], ['-5'], [''], ['€20'], ['20%'], ['2']]
    const asc = nextSort(null, 0)
    expect(visibleRows(rows, '', asc)).toEqual([1, 5, 3, 4, 0, 2])
    const desc = nextSort(asc, 0)
    expect(visibleRows(rows, '', desc)).toEqual([0, 3, 4, 5, 1, 2])
    expect(visibleRows(rows, '', nextSort(desc, 0))).toEqual([0, 1, 2, 3, 4, 5])
    expect(visibleRows([['Hello', 'World'], ['other']], 'WORLD', null)).toEqual([0])
    expect(visibleRows([['2026-02-01'], ['2025-12-01']], '', asc)).toEqual([1, 0])
    expect(visibleRows([['item10'], ['Item2']], '', asc)).toEqual([1, 0])
  })
  it('extracts rich text and emits safe RFC 4180 CSV', () => {
    expect(cellText(createElement('strong', {}, 'bold', createElement('code', {}, 'code')))).toBe('boldcode')
    expect(
      tableCsv([
        ['a,b', 'a"b', 'x\ny'],
        ['=SUM(A1)', '+cmd', '-5'],
        ['@cmd', '\tcmd', '\rcmd']
      ])
    ).toBe('"a,b","a""b","x\ny"\r\n\'=SUM(A1),\'+cmd,-5\r\n\'@cmd,\'\tcmd,"\'\rcmd"')
    expect(plainNumber('1,234.5')).toBe(1234.5)
    expect(plainNumber('12,34')).toBeNull()
    expect(tableFilename(new Date(2026, 0, 2, 3, 4))).toBe('table-2026-01-02-0304.xlsx')
  })
  it('writes STORE ZIP with valid CRCs, OOXML text and numeric cells', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
    const bytes = tableXlsx([['Header'], ['<&"\u0001'], ['1,234.5'], ['007'], ['=1+1'], ['+1234567890123456']])
    const view = new DataView(bytes.buffer)
    const decoder = new TextDecoder()
    const entries: Record<string, string> = {}
    let offset = 0
    while (view.getUint32(offset, true) === 0x04034b50) {
      expect(view.getUint16(offset + 8, true)).toBe(0)
      const size = view.getUint32(offset + 18, true)
      const nameLength = view.getUint16(offset + 26, true)
      const extra = view.getUint16(offset + 28, true)
      const name = decoder.decode(bytes.slice(offset + 30, offset + 30 + nameLength))
      const start = offset + 30 + nameLength + extra
      const data = bytes.slice(start, start + size)
      expect(crc32(data)).toBe(view.getUint32(offset + 14, true))
      entries[name] = decoder.decode(data)
      offset = start + size
    }
    expect(Object.keys(entries)).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/workbook.xml',
      'xl/_rels/workbook.xml.rels',
      'xl/worksheets/sheet1.xml',
      'xl/styles.xml'
    ])
    expect(view.getUint32(offset, true)).toBe(0x02014b50)
    expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50)
    const sheet = entries['xl/worksheets/sheet1.xml']
    expect(sheet).toContain('&lt;&amp;&quot;')
    expect(sheet).not.toContain('\u0001')
    expect(sheet).toContain('<c><v>1234.5</v></c>')
    expect(sheet).toContain('>007</t>')
    expect(sheet).toContain('>=1+1</t>')
    expect(sheet).not.toContain('<f>')
  })
})

describe('Markdown table wiring', () => {
  const text = '| Name | Value |\n| :--- | ---: |\n| **Bold** | 2 |\n| [Link](https://example.com) | 1 |'
  it('keeps rich cells and alignment with accessible controls', () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text }))
    expect(html).toContain('table-tools')
    expect(html).toContain('aria-sort="none"')
    expect(html).toContain('<strong>Bold</strong>')
    expect(html).toContain('href="https://example.com"')
    expect(html).toContain('text-align:right')
    expect(html).toContain('aria-label="Copy CSV"')
  })
  it('omits tools while streaming, inline, or with one body row', () => {
    for (const props of [{ text, live: true }, { text, inline: true }, { text: '| A |\n| - |\n| one |' }]) {
      expect(renderToStaticMarkup(createElement(Markdown, props))).not.toContain('table-tools')
    }
  })
})

describe('table tools review cases', () => {
  it('keeps numbers before text in a mixed column', () => {
    const asc = nextSort(null, 0)
    expect(visibleRows([['b'], ['10'], ['a'], ['2']], '', asc)).toEqual([3, 1, 2, 0])
  })
  it('reads mentions, commands and KaTeX source as text', () => {
    expect(cellText(createElement('span', { node: { tagName: 'mention' }, name: 'coder' }))).toBe('@coder')
    expect(cellText(createElement('mention', { name: 'coder' }))).toBe('@coder')
    expect(cellText(createElement('command', { name: 'review' }))).toBe('/review')
    const math = createElement(
      'span',
      { className: 'katex' },
      createElement('span', { className: 'katex-mathml' }, createElement('math', {}, 'x2', createElement('annotation', {}, 'x^2'))),
      createElement('span', { className: 'katex-html' }, 'x2')
    )
    expect(cellText(['n = ', math])).toBe('n = x^2')
  })
  it('renders a table of math as one readable copy', () => {
    const html = renderToStaticMarkup(createElement(Markdown, { text: '| A |\n| - |\n| $x^2$ |\n| 1 |' }))
    expect(html).toContain('table-copy-csv')
  })
})

describe('xlsx number cells', () => {
  it('saves currency and percent as numbers with a matching format', () => {
    expect(xlsxCell('20%')).toEqual({ value: 0.2, format: '0%' })
    expect(xlsxCell('14.5%')).toEqual({ value: 0.145, format: '0.0%' })
    expect(xlsxCell('-3%')).toEqual({ value: -0.03, format: '0%' })
    expect(xlsxCell('$1,200')).toEqual({ value: 1200, format: '"$"#,##0' })
    expect(xlsxCell('€1,200.50')).toEqual({ value: 1200.5, format: '"€"#,##0.00' })
    expect(xlsxCell('-$5')).toEqual({ value: -5, format: '"$"#,##0' })
    expect(xlsxCell('$-5')).toEqual({ value: -5, format: '"$"#,##0' })
    expect(xlsxCell('1,000')).toEqual({ value: 1000, format: '' })
  })
  it('keeps text, IDs and odd forms as text', () => {
    for (const text of ['007', '$007', '007%', '+44%', '$', '%', '$1,2', '-$-5', '20 %', 'USD 5', '$5.', '=1+1', '+1234567890123456'])
      expect(xlsxCell(text)).toEqual({ text })
  })
  it('writes the formats into styles.xml and bolds the header', () => {
    const bytes = tableXlsx([
      ['Cost', 'Share'],
      ['$1,200', '20%'],
      ['€3.50', '1,000']
    ])
    const text = new TextDecoder().decode(bytes)
    expect(text).toContain('<c s="1" t="inlineStr"><is><t xml:space="preserve">Cost</t>')
    expect(text).toContain('<c s="2"><v>1200</v></c><c s="3"><v>0.2</v></c>')
    expect(text).toContain('<c s="4"><v>3.5</v></c><c><v>1000</v></c>')
    expect(text).toContain('<numFmt numFmtId="164" formatCode="&quot;$&quot;#,##0"/>')
    expect(text).toContain('<numFmt numFmtId="166" formatCode="&quot;€&quot;#,##0.00"/>')
    expect(text).toContain('<cellXfs count="5">')
    expect(text).toContain('Target="styles.xml"')
  })
})
