import { INPUT_COMMAND_MAX, INPUT_PROMPT_MAX } from '@zumibot/shared/terminalInput'
import { InputIpcClient } from './inputIpc'
import { parentFacts, programOf } from './inputParent'

/**
 * SUDO_ASKPASS, SSH_ASKPASS, GIT_ASKPASS (`ask <prompt>`) and BROWSER (`link <url>`) for a command the agent runs. `ask` prints
 * the user's answer on stdout for the program that ran it and exits 0; anything else exits 1, which the program reads as no
 * answer. It writes nothing else, ever: stdout is the program's, and no error text may hold the answer.
 */
async function main(): Promise<number> {
  const token = process.env.ZUMIBOT_INPUT_CAPABILITY,
    path = process.env.ZUMIBOT_INPUT_IPC
  delete process.env.ELECTRON_RUN_AS_NODE
  const [mode, arg = ''] = process.argv.slice(2)
  if (!token || !path) return 1
  const signal = new AbortController().signal
  if (mode === 'link') {
    const ipc = await InputIpcClient.connect(path, token)
    try {
      return (await ipc.link(arg, signal)) ? 0 : 1
    } finally {
      ipc.close()
    }
  }
  if (mode !== 'ask') return 1
  // The program is read from the parent process, never from the arguments, which whoever runs the helper chooses.
  const facts = parentFacts(process.ppid)
  const program = facts ? programOf(facts) : null
  if (!facts || !program) return 1
  const ipc = await InputIpcClient.connect(path, token)
  try {
    const outcome = await ipc.ask(
      {
        program,
        prompt: arg.slice(0, INPUT_PROMPT_MAX * 4),
        ...(facts.command ? { command: facts.command.slice(0, INPUT_COMMAND_MAX * 4) } : {})
      },
      signal
    )
    if (!outcome.ok) return 1
    await new Promise<void>((resolve, reject) => process.stdout.write(`${outcome.value}\n`, (err) => (err ? reject(err) : resolve())))
    return 0
  } finally {
    ipc.close()
  }
}

main().then(
  (code) => process.exit(code),
  () => process.exit(1)
)
