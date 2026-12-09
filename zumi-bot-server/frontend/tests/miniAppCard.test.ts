import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Element } from 'hast'
import { describe, expect, it } from 'vitest'
import { MINIAPP_CODE_MAX } from '@zumibot/shared/miniApps'
import { ForeignContent, Markdown, MiniAppScope } from '../src/components/Markdown'
import {
  isMiniAppCodeOversized,
  miniAppFormatLabel,
  miniAppSourceFromNode,
  resolveMiniAppTitle,
  shouldRenderMiniApp,
  type MiniAppScopeValue
} from '../src/state/miniApps'

function makeScope(overrides: Partial<MiniAppScopeValue> = {}): MiniAppScopeValue {
  return {
    chatId: 'chat-1',
    messageId: 'msg-1',
    cwd: '/workspace/project',
    streaming: false,
    readOnly: false,
    ...overrides
  }
}

function makePre(className: string[] | undefined, text: string, options: { meta?: string; metastring?: string } = {}): Element {
  return {
    type: 'element',
    tagName: 'pre',
    properties: {},
    children: [
      {
        type: 'element',
        tagName: 'code',
        properties: {
          ...(className ? { className } : {}),
          ...(options.metastring !== undefined ? { metastring: options.metastring } : {})
        },
        ...(options.meta !== undefined ? { data: { meta: options.meta } } : {}),
        children: [{ type: 'text', value: text }]
      }
    ]
  }
}

describe('shouldRenderMiniApp', () => {
  it('returns false when scope is null or undefined', () => {
    expect(shouldRenderMiniApp(null, false)).toBe(false)
    expect(shouldRenderMiniApp(undefined, false)).toBe(false)
  })

  it('returns false when streaming, readOnly, or foreign is true', () => {
    expect(shouldRenderMiniApp(makeScope({ streaming: true }), false)).toBe(false)
    expect(shouldRenderMiniApp(makeScope({ readOnly: true }), false)).toBe(false)
    expect(shouldRenderMiniApp(makeScope(), true)).toBe(false)
  })

  it('returns true for finished, non-foreign, non-read-only chat replies', () => {
    expect(shouldRenderMiniApp(makeScope(), false)).toBe(true)
    expect(shouldRenderMiniApp(makeScope({ cwd: null }), false)).toBe(true)
  })
})

describe('miniAppSourceFromNode & resolveMiniAppTitle', () => {
  it('parses miniapp fence metadata from hast data.meta and properties.metastring', () => {
    const htmlBlock = makePre(['language-miniapp'], '<div>hello</div>\n', { meta: 'html title="Sales CSV Explorer"' })
    expect(miniAppSourceFromNode(htmlBlock)).toEqual({
      format: 'html',
      title: 'Sales CSV Explorer',
      code: '<div>hello</div>'
    })

    const tsxBlock = makePre(['language-miniapp'], 'export default function App() { return null }\n', {
      metastring: "tsx title='Trace Viewer'"
    })
    expect(miniAppSourceFromNode(tsxBlock)).toEqual({
      format: 'tsx',
      title: 'Trace Viewer',
      code: 'export default function App() { return null }'
    })
  })

  it('extracts HTML <title> when fence title is omitted and falls back to "Mini-App"', () => {
    const withHtmlTitle = makePre(['language-miniapp'], '<html><head><title> Budget Calc </title></head></html>\n')
    expect(miniAppSourceFromNode(withHtmlTitle)).toEqual({
      format: 'html',
      title: 'Budget Calc',
      code: '<html><head><title> Budget Calc </title></head></html>'
    })

    const bareHtml = makePre(['language-miniapp'], '<div>plain</div>\n')
    expect(miniAppSourceFromNode(bareHtml)).toEqual({
      format: 'html',
      title: 'Mini-App',
      code: '<div>plain</div>'
    })

    const bareJsx = makePre(['language-miniapp'], 'export default () => <div />\n', { meta: 'jsx' })
    expect(miniAppSourceFromNode(bareJsx)).toEqual({
      format: 'jsx',
      title: 'Mini-App',
      code: 'export default () => <div />'
    })

    expect(resolveMiniAppTitle('Fence Title', 'html', '<title>Ignored</title>')).toBe('Fence Title')
  })

  it('returns null for non-miniapp or malformed pre nodes', () => {
    expect(miniAppSourceFromNode(makePre(['language-javascript'], 'console.log(1)\n'))).toBeNull()
    expect(miniAppSourceFromNode(makePre(['language-mermaid'], 'graph TD\nA-->B\n'))).toBeNull()
    expect(miniAppSourceFromNode(makePre(['language-miniapp-extra'], 'x\n'))).toBeNull()
    expect(miniAppSourceFromNode(makePre(undefined, 'x\n'))).toBeNull()
    expect(miniAppSourceFromNode({ type: 'element', tagName: 'pre', properties: {}, children: [] })).toBeNull()
    expect(miniAppSourceFromNode(undefined)).toBeNull()
  })
})

describe('miniAppFormatLabel & isMiniAppCodeOversized', () => {
  it('maps formats to HTML or React badges and checks 200 KiB limit', () => {
    expect(miniAppFormatLabel('html')).toBe('HTML')
    expect(miniAppFormatLabel('jsx')).toBe('React')
    expect(miniAppFormatLabel('tsx')).toBe('React')

    expect(isMiniAppCodeOversized('a'.repeat(MINIAPP_CODE_MAX))).toBe(false)
    expect(isMiniAppCodeOversized('a'.repeat(MINIAPP_CODE_MAX + 1))).toBe(true)
  })
})

describe('Markdown miniapp fallback gating', () => {
  const md = '```miniapp html title="Demo"\n<div>hi</div>\n```'

  it('keeps miniapp blocks as plain code blocks when scope is null, streaming, readOnly, foreign, or live', () => {
    const noScope = renderToStaticMarkup(createElement(Markdown, { text: md }))
    expect(noScope).toContain('language-miniapp')
    expect(noScope).not.toContain('miniapp-card')

    const streaming = renderToStaticMarkup(
      createElement(MiniAppScope.Provider, { value: makeScope({ streaming: true }) }, createElement(Markdown, { text: md }))
    )
    expect(streaming).toContain('language-miniapp')
    expect(streaming).not.toContain('miniapp-card')

    const readOnly = renderToStaticMarkup(
      createElement(MiniAppScope.Provider, { value: makeScope({ readOnly: true }) }, createElement(Markdown, { text: md }))
    )
    expect(readOnly).toContain('language-miniapp')
    expect(readOnly).not.toContain('miniapp-card')

    const foreign = renderToStaticMarkup(
      createElement(
        ForeignContent.Provider,
        { value: true },
        createElement(MiniAppScope.Provider, { value: makeScope() }, createElement(Markdown, { text: md }))
      )
    )
    expect(foreign).toContain('language-miniapp')
    expect(foreign).not.toContain('miniapp-card')

    const live = renderToStaticMarkup(
      createElement(MiniAppScope.Provider, { value: makeScope() }, createElement(Markdown, { text: md, live: true }))
    )
    expect(live).toContain('language-miniapp')
    expect(live).not.toContain('miniapp-card')
  })
})
