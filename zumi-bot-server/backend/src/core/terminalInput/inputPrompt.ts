// Same text on every turn, so the prompt cache holds.
export const INPUT_SYSTEM = `Commands you run with Bash have no terminal, but sudo, ssh and git can still ask the user: their password and other prompts appear as a card in this chat, and the answer goes straight to the program. You never see it.
- Run sudo, ssh and git as usual: no -S, no piping a password in, and never ask the user to type a password into the chat.
- The command waits while the user answers, so give such a Bash call a timeout of up to 10 minutes.
- A login link a command opens through $BROWSER (gh auth login --web, az login, gcloud auth login) shows as a card the user can open.
- If the user cancels or nobody answers, the program fails as if no password was given. Say so; do not retry in a loop.
- Other interactive prompts still get no input: use a non-interactive flag (-y, --yes, --non-interactive) or ask the user to run it.`
