import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const html = readFileSync(join(__dirname, '../src/pages/picker.html'), 'utf8')
const js = readFileSync(join(__dirname, '../src/pages/picker.js'), 'utf8')

describe('server manager page', () => {
  it('ships no prefilled server address, so no owner domain reaches users', () => {
    const tag = html.match(/<input[^>]*id="url"[^>]*>/s)?.[0] ?? ''
    expect(tag).not.toBe('')
    expect(tag).not.toMatch(/\svalue=/)
    expect(html).not.toMatch(/mhdaljuboori/i)
  })

  it('has the server list, the add form and the home note', () => {
    expect(html).toMatch(/data-testid="server-list"/)
    expect(html).toMatch(/data-testid="add-server"/)
    expect(html).toContain("Home shows every server's waiting items. Keep the server you trust most at the top.")
    expect(html).toMatch(/id="done"/)
  })

  it('uses the multi-server bridge only', () => {
    expect(js).not.toMatch(/pickServer|currentChoice|innerHTML/)
    expect(js).toContain('window.zumibotPages')
    for (const m of ['servers', 'addServer', 'removeServer', 'renameServer', 'moveServer', 'closeManager', 'localKind', 'help']) {
      expect(js).toContain(`pages.${m}(`)
    }
  })

  it('says where ZumiBot runs in plain words, with a visible address label', () => {
    expect(html).toContain('On this computer')
    expect(html).toContain('On my own server')
    expect(html).not.toMatch(/<strong>(VPS|Local)<\/strong>/)
    expect(html).toMatch(/<label[^>]*id="url-row"[^>]*>\s*Server address/)
  })

  it('stops a second Local server before submit and asks once before removing', () => {
    expect(js).toContain('Only one server can run on this computer.')
    expect(js).toContain('Stop and remove?')
  })

  it('keeps the WSL note and the Mac shortcut swap', () => {
    expect(js).toContain('Run the server in WSL2 on this computer.')
    expect(js).toContain('Cmd+Shift+S')
  })
})
