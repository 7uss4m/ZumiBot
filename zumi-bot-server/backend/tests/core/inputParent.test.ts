import { describe, expect, it } from 'vitest'
import { parentFacts, programOf, type ParentFacts } from '../../src/core/terminalInput/inputParent'

const facts = (o: Partial<ParentFacts>): ParentFacts => ({ exe: '', name: '', euid: 1000, exeOwner: 0, command: '', ...o })

describe('programOf', () => {
  it('sudo only when it runs as root', () => {
    expect(programOf(facts({ name: 'sudo', euid: 0, exeOwner: null }))).toBe('sudo')
    expect(programOf(facts({ name: 'sudo', euid: 1000 }))).toBeNull()
  })

  it('ssh and git only from a root-owned executable', () => {
    expect(programOf(facts({ exe: '/usr/bin/ssh' }))).toBe('ssh')
    expect(programOf(facts({ exe: '/usr/lib/git-core/git-remote-https' }))).toBe('git')
    expect(programOf(facts({ exe: '/usr/lib/git-core/git-remote-http' }))).toBe('git')
    expect(programOf(facts({ exe: '/tmp/ssh', exeOwner: 1000 }))).toBeNull()
  })

  it('anything else, git itself included (git credential fill would print the answer), gets nothing', () => {
    for (const exe of ['/usr/bin/git', '/usr/bin/bash', '/usr/bin/node', '/usr/bin/python3']) expect(programOf(facts({ exe }))).toBeNull()
  })
})

describe('parentFacts', () => {
  it.runIf(process.platform === 'linux')('reads this process on Linux', () => {
    const f = parentFacts(process.pid)!
    expect(f.exe).toBe(process.execPath)
    expect(f.euid).toBe(process.geteuid?.())
    expect(f.command).toContain('node')
  })

  it('knows nothing on Windows', () => {
    expect(parentFacts(1, 'win32')).toBeNull()
  })
})
