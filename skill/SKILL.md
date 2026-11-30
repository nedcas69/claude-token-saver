---
name: token-saver
description: Save Claude tokens by delegating token-heavy, self-contained work (generating new files, boilerplate, tests, translations, long texts, summaries of big files, second-opinion reviews) to free external LLMs through the token-saver MCP tools (delegate, delegate_checked, review, free_models), then only verifying the result. Use whenever a task involves producing or reading a lot of text/code and the token-saver tools are available.
---

# Token saver: delegate the heavy lifting, keep the judgment

You have MCP tools that call **free** LLM APIs (Gemini, DeepSeek, Qwen, Kimi, GPT-OSS, Llama, Mistral... picked and refreshed daily). Your own tokens are the scarce resource. Spend them on planning, decisions and verification; let free models do bulk generation and bulk reading.

## Tools
- `delegate` — one free model does a task. Fast.
- `delegate_checked` — model A drafts, a model from another family reviews, A fixes, reviewer re-checks. Use for anything that matters.
- `review` — 1-3 free models review files/text you point at (e.g. code you just wrote). Returns only verdict + issues.
- `free_models` — what's available today and how tasks are routed. Run it once at the start of a session if unsure.

## When to delegate (big savings)
- New files or modules, boilerplate, CRUD, config, migrations, test suites, fixtures, seed data.
- Rewriting/translating/formatting long text; marketing copy; docs; READMEs.
- Reading big files, logs or docs: `kind: "summarize"` with `files` — the content never enters your context.
- A cheap second opinion on your own work before you finish: `review`.

## When NOT to delegate
- Edits of a few lines — doing it yourself is cheaper than writing the brief.
- Hard debugging or architecture decisions that need your understanding of the whole repo.
- Anything you'd have to explain at more length than just doing it.

## How to brief (this is what makes it work)
1. The free model sees **only** `task` + `files`. Make `task` self-contained: language, framework, versions, file conventions, exact output, edge cases, what "done" means.
2. Pass context as `files` paths, never paste file contents into `task` — paths cost you nothing.
3. For generated files use `save_to` (plus `overwrite: true` to replace an existing file). Otherwise you'd spend output tokens re-typing the model's code.
4. Choose `kind`: code · text · summarize · review · reasoning · general.

## Verify — always
- After `save_to`, Read the file (or the relevant part) and check it against the requirements. Run tests, the linter or the build when the project has them — that's cheap for you.
- Trust `delegate_checked` more when FINAL STATUS is PASS, but still check. If it lists OPEN ISSUES, fix those yourself or delegate a focused fix.
- If a tool says no free model is available, just do the task yourself.

## Privacy
Secret values in files (.env, keys, tokens, passwords, connection strings) are masked automatically before sending. Free tiers may use prompts for training, so never put secrets directly into `task`.
