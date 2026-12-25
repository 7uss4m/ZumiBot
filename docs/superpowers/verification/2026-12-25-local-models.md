# Local models: real-model check (2026-12-25)

Task 1 of the [plan](../plans/2026-12-25-local-models.md). Run with `npm run probe:local` (`zumi-bot-server/e2e/localProbe.mjs`).

**Machine:** i5-10500, 31 GB RAM, CPU only. **Claude CLI:** 2.1.353. **Context:** 32,000 tokens on both servers.

## Results

| Check | LM Studio (llmster 0.1.6-1), `qwen/qwen3.5-4b` Q4_K_M, through a test relay | Ollama 0.40.26, `qwen3.5:4b` Q4_K_M, direct |
|---|---|---|
| reply | pass, 15 s | pass, 16 s |
| resume | pass, 22 s | pass, 21 s |
| approval | pass, 103 s | pass, 116 s |
| deny | pass, 24 s | pass, 22 s |
| stop | pass, 0.01 s after the interrupt | pass, 0.02 s after the interrupt |
| compact | pass, 195 s (an earlier run hit a 120 s limit) | pass, 213 s |
| thinking | pass, 14 s | pass, 11 s |
| leak trap | 0 requests | 0 requests |

Speed on LM Studio: about 47 tokens/s reading, 7 tokens/s writing. The first request with tools (3,698 tokens) took 79 s to read.

## Second run, through ZumiBot's own relay

Same machine, models and context, after the relay was built (`localRelay.ts`). This is the path a Local agent uses.

| Check | LM Studio | Ollama |
|---|---|---|
| reply | pass, 14 s | pass, 14 s |
| resume | pass, 31 s | pass, 24 s |
| approval | pass, 108 s | pass, 86 s |
| deny | pass, 29 s | pass, 21 s |
| stop | pass, 0.02 s after the interrupt | pass, 0.02 s after the interrupt |
| compact | pass, 187 s | pass, 175 s |
| thinking | pass, 13 s | pass, 10 s |
| leak trap | 0 requests | 0 requests |

## Gate

Both servers pass every check, so the plan can go on. LM Studio passes only through a relay. The user chose to build one into ZumiBot; it is Task 5A of the plan.

## Findings

1. **LM Studio fails when connected directly.** For a model ID it does not know, the CLI sends `role: "system"` entries inside `messages`. This model's chat template raises `System message must be...`, LM Studio answers with a server error, and the CLI retries without showing one. Ollama accepted the same request.
2. **A relay that rejects those entries fixes it.** On `400 messages.N: Unexpected role "system"` the CLI resends the text in user messages. The test relay did only that. It is not product code.
3. **`modelOverrides` also fixes `reply`** (`--behaves-as claude-haiku-4-5`), the only check run that way. The CLI documentation says `CLAUDE_CODE_MAX_CONTEXT_TOKENS` then applies only with `DISABLE_COMPACT` set, so automatic compaction would not follow the real window.
4. **Read the loaded window, not the model's maximum.** Both servers list 262,144 for this model while serving 32,000. The real value is `loaded_instances[].config.context_length` in LM Studio's `/api/v1/models` and `context_length` in Ollama's `/api/ps`. Both are empty until a model is loaded.
5. **Filter the model lists.** LM Studio lists an embedding model (`type: "embedding"`). Ollama's API reference says a cloud model carries `remote_model` and `remote_host`. No cloud entry was captured, because that needs an Ollama account.

Server answers are saved in `zumi-bot-server/backend/tests/fixtures/local/`.
