import { readFileSync } from 'node:fs'
import { VAULT_GUARD_TEXT } from '../vault/vaultGuard'
import { decodePrivate, grokPathVerdict } from './grokPathGuard'

// Child entry of the Grok vault guard's path check (grokGuard.ts). Exit 2 blocks the call; any failure does too.
delete process.env.ELECTRON_RUN_AS_NODE
let blocked: string | null = VAULT_GUARD_TEXT
try {
  const priv = decodePrivate(process.argv[2])
  if (priv !== null) blocked = grokPathVerdict(readFileSync(0, 'utf8'), priv)
} catch {
  /* stays blocked */
}
if (blocked !== null) process.stderr.write(blocked + '\n')
process.exitCode = blocked === null ? 0 : 2
