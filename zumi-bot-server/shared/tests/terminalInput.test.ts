import { describe, expect, it } from 'vitest'
import { cleanInputText, INPUT_VALUE_MAX, inputKindOf, inputLink, inputValueError } from '../src/terminalInput'

describe('terminal input rules', () => {
  it('cleans prompt text', () => {
    expect(cleanInputText('  [sudo]​ password\n for sam:  ', 300)).toBe('[sudo] password for sam:')
    expect(cleanInputText('\u001b[31mred‮', 300)).toBe('[31mred')
    expect(cleanInputText('abcdef', 3)).toBe('abc')
  })

  it('kinds', () => {
    expect(inputKindOf('sudo', 'anything')).toBe('secret')
    expect(inputKindOf('git', "Password for 'https://sam@github.com': ")).toBe('secret')
    expect(inputKindOf('ssh', 'Enter PIN for key:')).toBe('secret')
    expect(inputKindOf('git', "Username for 'https://github.com': ")).toBe('text')
    expect(inputKindOf('ssh', 'Are you sure you want to continue connecting (yes/no/[fingerprint])?')).toBe('text')
  })

  it('links: http and https only, no user info', () => {
    expect(inputLink(' https://github.com/login/device ')).toBe('https://github.com/login/device')
    expect(inputLink('http://localhost:8400/callback?code=1')).toBe('http://localhost:8400/callback?code=1')
    expect(inputLink('javascript:alert(1)')).toBeNull()
    expect(inputLink('file:///etc/passwd')).toBeNull()
    expect(inputLink('https://user:pw@example.com')).toBeNull()
    expect(inputLink('not a url')).toBeNull()
    expect(inputLink(`https://x.test/${'a'.repeat(3000)}`)).toBeNull()
  })

  it('answers are one line', () => {
    expect(inputValueError('hunter2')).toBeNull()
    expect(inputValueError('')).toBeNull()
    expect(inputValueError('a\nb')).not.toBeNull()
    expect(inputValueError('a\0b')).not.toBeNull()
    expect(inputValueError('a'.repeat(INPUT_VALUE_MAX + 1))).not.toBeNull()
  })
})
