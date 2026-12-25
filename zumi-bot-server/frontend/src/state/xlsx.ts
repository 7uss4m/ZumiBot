import { plainNumber } from './tableTools'

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
  }
  return (crc ^ 0xffffffff) >>> 0
}

// 1 January 1980, zip's first day: a zero date names no day, and some unzip tools refuse it.
const DAY_ONE = 33

export function zipStore(entries: Record<string, string | Uint8Array>): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder()
  const local: number[] = [],
    central: number[] = []
  const word = (out: number[], n: number, size: number) => {
    for (let i = 0; i < size; i++) out.push((n >>> (8 * i)) & 255)
  }
  for (const [name, body] of Object.entries(entries)) {
    const filename = encoder.encode(name),
      data = typeof body === 'string' ? encoder.encode(body) : body,
      crc = crc32(data),
      offset = local.length
    word(local, 0x04034b50, 4)
    for (const n of [20, 0, 0, 0, DAY_ONE]) word(local, n, 2)
    for (const n of [crc, data.length, data.length]) word(local, n, 4)
    word(local, filename.length, 2)
    word(local, 0, 2)
    for (const byte of filename) local.push(byte)
    for (const byte of data) local.push(byte)
    word(central, 0x02014b50, 4)
    for (const n of [20, 20, 0, 0, 0, DAY_ONE]) word(central, n, 2)
    for (const n of [crc, data.length, data.length]) word(central, n, 4)
    for (const n of [filename.length, 0, 0, 0, 0]) word(central, n, 2)
    word(central, 0, 4)
    word(central, offset, 4)
    for (const byte of filename) central.push(byte)
  }
  const end: number[] = []
  word(end, 0x06054b50, 4)
  for (const n of [0, 0, Object.keys(entries).length, Object.keys(entries).length]) word(end, n, 2)
  word(end, central.length, 4)
  word(end, local.length, 4)
  word(end, 0, 2)
  return new Uint8Array([...local, ...central, ...end])
}

function xml(text: string): string {
  return Array.from(text)
    .filter((c) => {
      const n = c.codePointAt(0)!
      return n === 9 || n === 10 || n === 13 || (n >= 32 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || n >= 0x10000
    })
    .join('')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
}

/** A cell as the sheet stores it: a number with its display format ('' for General), or text. */
export type XlsxCell = { value: number; format: string } | { text: string }

// IDs and long phone-like values must survive spreadsheet number conversion: no leading zero, no '+', 15 digits at most.
function number(text: string): number | null {
  const n = plainNumber(text)
  return n !== null && !text.startsWith('+') && !/^-?0\d/.test(text.replaceAll(',', '')) && text.replace(/\D/g, '').length <= 15 ? n : null
}

const decimals = (text: string) => text.split('.')[1]?.length ?? 0
// Cut float noise from the /100, so 14.5% is 0.145 and not 0.14500000000000002.
const tidy = (n: number) => Number(n.toPrecision(15))

/** `$1,200` and `20%` become numbers formatted as shown, so SUM and charts count them; everything else stays as before. */
export function xlsxCell(text: string): XlsxCell {
  const n = number(text)
  if (n !== null) return { value: n, format: '' }
  const percent = /^(.+)%$/.exec(text)
  const p = percent && number(percent[1])
  if (percent && p !== null) {
    const places = decimals(percent[1])
    return { value: tidy(p / 100), format: places ? `0.${'0'.repeat(places)}%` : '0%' }
  }
  // -$5 and $-5 both mean minus five dollars.
  const money = /^(-?)([$€£¥])(-?)([\d,.]+)$/.exec(text)
  const m = money && !(money[1] && money[3]) ? number(money[4]) : null
  if (money && m !== null) {
    const places = decimals(money[4])
    const grouped = `"${money[2]}"#,##0${places ? '.' + '0'.repeat(places) : ''}`
    return { value: money[1] || money[3] ? -m : m, format: grouped }
  }
  return { text }
}

export function tableXlsx(rows: string[][]): Uint8Array<ArrayBuffer> {
  // Style 0 is General, 1 the bold header; each number format after that gets its own style, ids from 164 (custom).
  const formats: string[] = []
  const style = (format: string) => {
    if (!format) return 0
    if (!formats.includes(format)) formats.push(format)
    return 2 + formats.indexOf(format)
  }
  const sheet = rows
    .map(
      (row, r) =>
        '<row>' +
        row
          .map((text) => {
            if (r === 0) return `<c s="1" t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>`
            const cell = xlsxCell(text)
            if ('text' in cell) return `<c t="inlineStr"><is><t xml:space="preserve">${xml(text)}</t></is></c>`
            const s = style(cell.format)
            return `<c${s ? ` s="${s}"` : ''}><v>${cell.value}</v></c>`
          })
          .join('') +
        '</row>'
    )
    .join('')
  const numFmts = formats.length
    ? `<numFmts count="${formats.length}">${formats.map((f, i) => `<numFmt numFmtId="${164 + i}" formatCode="${xml(f)}"/>`).join('')}</numFmts>`
    : ''
  const styles =
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    numFmts +
    '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    `<cellXfs count="${2 + formats.length}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
    formats.map((_, i) => `<xf numFmtId="${164 + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`).join('') +
    '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
  return zipStore({
    '[Content_Types].xml':
      '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml':
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Table" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet}</sheetData></worksheet>`,
    'xl/styles.xml': styles
  })
}
