import { describe, expect, it } from 'vitest'
import { SHAPE_PATHS } from '@zumibot/shared/botShapes'
import { agentIconSvg } from '../../../src/core/embeds/agentIcon'

describe('agentIconSvg', () => {
  it('draws the agent shape in the given fill, as a stand-alone svg', () => {
    const svg = agentIconSvg('cat', '#ffffff')
    expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"')).toBe(true)
    expect(svg).toContain(`d="${SHAPE_PATHS.cat.body} ${SHAPE_PATHS.cat.eyes}"`)
    expect(svg).toContain('fill="#ffffff"')
    expect(svg).toContain('fill-rule="evenodd"')
  })

  it('maps an old face to its shape and an unknown or missing icon to the default', () => {
    expect(agentIconSvg('wink', '#111111')).toBe(agentIconSvg('cat', '#111111'))
    expect(agentIconSvg(null, '#111111')).toBe(agentIconSvg('robot', '#111111'))
    expect(agentIconSvg('no-such-icon', '#111111')).toBe(agentIconSvg('robot', '#111111'))
    expect(agentIconSvg('constructor', '#111111')).toBe(agentIconSvg('robot', '#111111'))
  })

  it('never puts anything but a #rrggbb in the fill', () => {
    const svg = agentIconSvg('robot', '"/><script>alert(1)</script>')
    expect(svg).not.toContain('script')
    expect(svg).toContain('fill="#ffffff"')
  })

  it('gives a dark page its own fill through a media rule, and only for a #rrggbb', () => {
    const svg = agentIconSvg('cat', '#111111', '#EEEEEE')
    expect(svg).toContain('fill="#111111"')
    expect(svg).toContain('@media (prefers-color-scheme:dark){path{fill:#eeeeee}}')
    expect(agentIconSvg('cat', '#111111', 'red;}</style><script>')).toBe(agentIconSvg('cat', '#111111'))
    expect(svg).not.toMatch(/<script|on\w+=|href|<foreignObject|url\(/i)
  })

  it('holds nothing that can run: no script, event handler, link or external reference', () => {
    for (const icon of [null, 'robot', 'cat', 'chat']) {
      const svg = agentIconSvg(icon, '#111111')
      expect(svg).not.toMatch(/<script|on\w+=|href|<foreignObject|<style|url\(/i)
    }
  })
})
