// Terminal input: a command the agent runs with Bash has no terminal, so sudo, ssh and git ask through a helper
// (SUDO_ASKPASS, SSH_ASKPASS, GIT_ASKPASS) that shows a card in the chat, and $BROWSER turns a login link into a card.
// See docs/architecture/terminal-input.md.

export const INPUT_PROMPT_MAX = 300
export const INPUT_COMMAND_MAX = 300
export const INPUT_VALUE_MAX = 4096
export const INPUT_URL_MAX = 2048
export const INPUT_ID_MAX = 100

// The program that asked, read by the helper from its parent process, never from the agent's arguments.
export type InputProgram = 'sudo' | 'ssh' | 'git'
export const INPUT_PROGRAMS: readonly InputProgram[] = ['sudo', 'ssh', 'git']

// secret: typed into a masked field; text: a visible one (a username, a host key's yes/no); link: a login URL, nothing to answer.
export type InputKind = 'secret' | 'text' | 'link'
export type InputStatus = 'pending' | 'answered' | 'cancelled' | 'expired' | 'interrupted' | 'link'

export interface InputRequest {
  id: string
  chatId: string
  turnId: string
  agent: string
  kind: InputKind
  program?: InputProgram
  // What the program printed as its prompt ("[sudo] password for sam: "), cleaned.
  prompt: string
  // The asking program's own command line (`sudo apt install x`), cleaned; absent when it could not be read.
  command?: string
  // A link card's URL, http or https only.
  url?: string
  createdAt: number
  status: InputStatus
}

// Controls, format and default-ignorable characters (bidi, zero-width, tags, variation selectors), separators, lone surrogates.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{DI}\p{Cs}]/gu

/** Text a card may show: whitespace collapsed, nothing hidden, at most `max` characters. */
export function cleanInputText(raw: string, max: number): string {
  const text = raw.replace(/\s+/gu, ' ').replace(HIDDEN, '').replace(/\s+/gu, ' ').trim()
  return Array.from(text).slice(0, max).join('').trim()
}

// sudo always asks for a password. ssh and git ask for passwords and passphrases, but also a username or a host key's yes/no.
const SECRET_WORDS = /pass(word|phrase|code)?|\bpin\b|token|secret|otp|one-time|verification code|2fa/i

export function inputKindOf(program: InputProgram, prompt: string): 'secret' | 'text' {
  return program === 'sudo' || SECRET_WORDS.test(prompt) ? 'secret' : 'text'
}

/** The link a card may show, or null: http or https only, no user info, at most INPUT_URL_MAX characters. */
export function inputLink(raw: string): string | null {
  const text = raw.trim()
  if (!text || text.length > INPUT_URL_MAX) return null
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
  if (url.username || url.password) return null
  return url.href.length > INPUT_URL_MAX ? null : url.href
}

/** Null when the answer can go back to the program: one line, no NUL, at most INPUT_VALUE_MAX characters. */
export function inputValueError(value: string): string | null {
  if (value.length > INPUT_VALUE_MAX) return 'The answer is too long.'
  if (/[\r\n\0]/.test(value)) return 'The answer must be one line.'
  return null
}
