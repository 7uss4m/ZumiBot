import { execFileSync } from 'node:child_process'
import { readFileSync, readlinkSync, statSync } from 'node:fs'
import { basename } from 'node:path'
import type { InputProgram } from '@zumibot/shared/terminalInput'

/** What the helper can read about the process that ran it. Any field may be missing. */
export interface ParentFacts {
  // The executable's path (empty when unreadable: a root process's /proc/<pid>/exe is not ours to read).
  exe: string
  // The process name the kernel keeps (Linux comm, or the executable's base name).
  name: string
  // The effective user id, or null when unknown.
  euid: number | null
  // Owner of the executable file, or null when unknown.
  exeOwner: number | null
  // The command line, arguments joined by spaces.
  command: string
}

/**
 * The program that asked, or null when the parent is not one we answer for. sudo runs as root, so it is known by its name and
 * its effective uid 0, which no process of the user's can have. ssh and git run as the user, so their executable must be a
 * root-owned file. A speed bump against a card naming the wrong program, not a wall: see the doc's honest limits.
 */
export function programOf(f: ParentFacts): InputProgram | null {
  const name = basename(f.exe || f.name)
  if (name === 'sudo' && f.euid === 0) return 'sudo'
  if (f.exeOwner !== 0) return null
  if (name === 'ssh') return 'ssh'
  if (name === 'git-remote-http' || name === 'git-remote-https') return 'git'
  return null
}

const owner = (path: string): number | null => {
  try {
    return path ? statSync(path).uid : null
  } catch {
    return null
  }
}

function linuxFacts(pid: number): ParentFacts {
  const read = (file: string) => {
    try {
      return readFileSync(`/proc/${pid}/${file}`, 'utf8')
    } catch {
      return ''
    }
  }
  let exe = ''
  try {
    exe = readlinkSync(`/proc/${pid}/exe`)
  } catch {
    /* A root process: its exe link is not readable, its name and uid are. */
  }
  const uid = /^Uid:\s+\d+\s+(\d+)/m.exec(read('status'))
  return {
    exe,
    name: read('comm').trim(),
    euid: uid ? Number(uid[1]) : null,
    exeOwner: owner(exe),
    command: read('cmdline').split('\0').filter(Boolean).join(' ')
  }
}

function macFacts(pid: number): ParentFacts {
  const ps = (field: string) => {
    try {
      return execFileSync('/bin/ps', ['-o', `${field}=`, '-p', String(pid)], { encoding: 'utf8', timeout: 2000 }).trim()
    } catch {
      return ''
    }
  }
  const exe = ps('comm')
  const uid = ps('uid')
  return { exe, name: basename(exe), euid: /^\d+$/.test(uid) ? Number(uid) : null, exeOwner: owner(exe), command: ps('command') }
}

export function parentFacts(pid: number, platform: NodeJS.Platform = process.platform): ParentFacts | null {
  if (platform === 'linux') return linuxFacts(pid)
  if (platform === 'darwin') return macFacts(pid)
  return null
}
