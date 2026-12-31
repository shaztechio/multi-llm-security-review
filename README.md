# multi-llm-security-review

A reusable GitHub Actions workflow that runs **Claude Code** and **Codex** (and, opt-in, an
**OpenRouter** model or **Gemini**) against a repo. Each agent reviews the whole codebase for security issues, fixes what it is confident about, and
opens its own PR with the fixes and a findings report. One PR per agent; there is no cross-model merge.
Findings are also uploaded as SARIF to the repo's code scanning alerts, which only collaborators can see.

The same script also runs locally, so CI and local runs behave identically.

| Path | What it is |
|---|---|
| `.github/workflows/security-review.yml` | The reusable workflow (`workflow_call`). One matrix job per selected provider. |
| `examples/caller.yml` | Basic "Run workflow" form: four provider checkboxes, stream logs, and draft PRs. |
| `examples/caller-advanced.yml` | Optional advanced form with model overrides, OpenRouter tuning, live logs, and SARIF controls. |
| `scripts/security-review.mjs` | The tool. Node 18+, no dependencies. The workflow fetches it from this repo. |
| `scripts/update-models.mjs` | Refreshes the [default models](#default-models) table from the pinned and latest agent CLIs. |
| `.github/workflows/no-secrets.yml` | Guard that fails if this repo can see any provider API key. |
| `extras/` | Earlier bash script and single-repo workflow. Superseded, kept for reference only. |
| `LICENSE` | Apache License 2.0. |

## Use it from another repo

1. Copy [`examples/caller.yml`](examples/caller.yml) to `.github/workflows/security-review.yml` in the repo
   you want reviewed. Optionally copy [`examples/caller-advanced.yml`](examples/caller-advanced.yml)
   to `.github/workflows/security-review-advanced.yml` alongside it.
2. In that repo, add a secret for each provider you'll use (see [API keys](#api-keys)).
3. In that repo, enable Settings â†’ Actions â†’ General â†’ **Allow GitHub Actions to create and approve pull requests**.
4. Actions tab â†’ **Security review** â†’ **Run workflow**, tick the providers, run.

Each selected agent opens a PR on a `security-review/<agent>-<YYYYMMDD-HHMM>` branch. Its report is
committed under `security-reviews/` and included in the PR body, truncated to 60k characters. Its
findings are also uploaded to code scanning (see [Code scanning](#code-scanning)).

The workflow runs on demand only (`workflow_dispatch`). The caller grants `contents: write` and
`pull-requests: write`, plus `security-events: write` and `actions: read` for the code scanning upload.
If you copied an older `caller.yml`, add those two permissions; the basic example
always enables SARIF, while the advanced example exposes `upload-sarif`. The workflow
declares exactly these permissions per job, and a reusable workflow can't request more than its caller
grants, so a caller without them now fails to start rather than failing at the SARIF upload.

The calling repo must also allow Actions to open PRs: Settings â†’ Actions â†’ General â†’ Workflow permissions â†’
tick **Allow GitHub Actions to create and approve pull requests**. Without it `gh pr create` fails. If the box
is greyed out, an organisation policy is blocking it; enable it under the org's Actions settings first.

The basic form has six options: the four providers (with each default model shown in its label), **Stream logs**, and **Open PRs as drafts**.
It defaults to `claude-opus-5-6`, `gpt-6.3-astra`, `gemini-4-carbon`, and `z-ai/glm-5.3:floor` for
OpenRouter, with SARIF uploads enabled. Both example forms enable stream logs by default;
untick **Stream logs** to disable them. Choose **Security review (advanced)** for model
overrides, OpenRouter turn/compaction limits, or to disable SARIF
on a private repo without GitHub Code Security. Both examples explicitly forward only
the four provider secrets and pin the reusable workflow and tool checkout to the same
release commit. Keep both copies' pins and defaults in step when upgrading.

### Inputs

The following inputs belong to the reusable workflow; the advanced example exposes
the commonly adjusted subset. Additional inputs can be set in the caller's `with:` block.

| Input | Default | Notes |
|---|---|---|
| `anthropic` / `openai` | `true` | Which agents to run. |
| `claude-model` | `claude-opus-5-6` | Claude model override. |
| `claude-cli-version` | `2.1.358` | Exact `@anthropic-ai/claude-code` version installed for the `claude` and `openrouter` agents. Pinned so a compromised release can't run with your keys; bump it deliberately. |
| `codex-model` | `gpt-6.3-astra` | Codex model override. |
| `codex-effort` | `medium` | Codex reasoning effort. |
| `gemini` | `false` | Run Gemini (experimental; requires `GEMINI_API_KEY`). |
| `gemini-model` | `gemini-4-carbon` | Gemini model override. |
| `gemini-cli-version` | `0.74.1` | Exact Gemini CLI version installed in CI. |
| `openrouter` | `false` | Also run an OpenRouter model (experimental, see [OpenRouter](#openrouter)). |
| `openrouter-model` | `z-ai/glm-5.3` | OpenRouter model slug. |
| `openrouter-max-output-tokens` | `16000` | Output cap per request. OpenRouter reserves credit from it, so lower needs less balance. |
| `openrouter-max-context-tokens` | Claude Code's 200k | The model's real context window, if you know it. Do not raise it to 1M to "use" a big window: turns get more expensive. |
| `openrouter-auto-compact-window` | `100000` | Compact the conversation at this many tokens (100000 to 1000000). Every turn re-sends it, so smaller is cheaper. |
| `openrouter-max-turns` | none | Stop after this many turns. Reaching it fails the run, with no PR if the report was not written yet. |
| `stream-logs` | `false` | One progress line per tool call in the job log, for the Claude, OpenRouter and Gemini agents. See [Live progress](#live-progress). |
| `draft` | `true` | Open PRs as drafts. |
| `upload-sarif` | `true` | Upload findings to code scanning. Untick on private repos without GitHub Code Security. |
| `base-branch` | repo default | Branch to review and target. |
| `agent-timeout-minutes` | `60` | Kills an agent that runs longer. Keep under 105 (the job limit is 120). |
| `tool-repository` / `tool-ref` | this repo / `main` | Where the script is fetched from. Keep `tool-ref` in step with the `@ref` on the `uses:` line. |

To pin a release, set both `uses: shaztechio/multi-llm-security-review/.github/workflows/security-review.yml@1.0.0`
**and** `tool-ref: 1.0.0`.

## API keys

Set `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY` and/or `OPENROUTER_API_KEY` as secrets **in each calling repo**
(only for the providers you tick). The examples pass these four secrets explicitly to the reusable workflow.

Never add them to this repo:

- `no-secrets.yml` fails if this repo can see any of them, including org secrets shared with it. It runs on
  every push and PR, and weekly. If you use org secrets, share them only with selected repos and leave
  this one out.
- The reusable workflow refuses to run from this repo.
- A run fails if a ticked provider has no key.

Keep this repo public (it contains no secrets), or grant callers access under
Settings â†’ Actions â†’ General â†’ Access.

## Code scanning

Each agent also writes its findings (fixed or not) as SARIF. The workflow uploads them to the calling
repo's **Security â†’ Code scanning** page, one category per agent (`security-review-claude` and so on),
attached to the reviewed branch and commit.

- Alerts are visible only to people with write or security access, not the public.
- Free on public repos. Private repos need a GitHub Code Security license; without one, use the advanced form and untick
  `upload-sarif` or the upload step fails.
- The SARIF is never committed to the PR.
- Alerts close when a later run of the same agent no longer reports them, so run again after merging fixes.
- Before upload, the script tidies what the agent wrote: paths made repo-relative, a line number on
  every location, and findings without a file location dropped.

## How each agent runs

Each agent works in its own git worktree off `origin/<base>` and writes `.security-review.md` and
`.security-review.sarif`. The script moves the SARIF out of the worktree, then commits the fixes and the
report, pushes, and runs `gh pr create`. Agents never commit or push themselves.

| Agent | Command | Permissions |
|---|---|---|
| Claude Code | `claude -p â€¦ --model claude-opus-5-6 --permission-mode acceptEdits --allowedTools Read,Edit,Write,Glob,Grep` | Edits only, no shell (so it can't run tests). |
| Codex | `openai/codex-action` (`:workspace` profile, `drop-sudo`) | Workspace-write sandbox; the action sets up user namespaces on GitHub runners. |
| Gemini | `gemini --prompt … --model gemini-4-carbon --approval-mode auto_edit` | File tools only; no shell, hooks or MCP. |
| OpenRouter | `claude -p â€¦` with `ANTHROPIC_BASE_URL=https://openrouter.ai/api` | Same as Claude Code. Opt-in; see below. |

## Default models

The workflow, caller examples, and local script explicitly default all three first-party agents to
the **Best Model (No Program, Guardrailed)** tier (`claude-opus-5-6`, `gemini-4-carbon`, and
`gpt-6.3-astra`), and the caller workflow dialogs display these defaults in each provider's label.
The table below compares each CLI's built-in default (at the pinned CI version vs. latest CLI)
alongside the repo's explicit default override:

- **Anthropic (`claude`):** Pinned to `claude-opus-5-6` via `claude-model` / `CLAUDE_MODEL` (CI pins
  `claude-cli-version` to `2.1.358`).
- **Google (`gemini`):** `@google/gemini-cli` defaults natively to `gemini-2.5-pro`, so both the
  workflow and local script explicitly override it to `gemini-4-carbon` via `gemini-model` /
  `GEMINI_MODEL` (CI pins `gemini-cli-version` to `0.74.1`).
- **OpenAI (`codex`):** Pinned to `gpt-6.3-astra` via `codex-model` / `CODEX_MODEL`.
  `openai/codex-action@v1.11` runs without `codex-version`, installing `@openai/codex@latest` at
  runtime.

<!-- BEGIN DEFAULT MODELS -->
| Provider | CLI | Default Model (CI Version) | Default Model (Latest CLI) | Repo Override |
|---|---|---|---|---|
| **Anthropic** | `@anthropic-ai/claude-code` | `claude-opus-5-6` (`2.1.358`) | `claude-opus-5-6` (`2.1.358`) | `claude-opus-5-6` |
| **Google** | `@google/gemini-cli` | `gemini-2.5-pro` (`0.74.1`) | `gemini-2.5-pro` (`0.74.1`) | `gemini-4-carbon` |
| **OpenAI** | `@openai/codex` | `gpt-6.3-astra` (unpinned → `0.180.0`) | `gpt-6.3-astra` (`0.180.0`) | `gpt-6.3-astra` |
<!-- END DEFAULT MODELS -->

Refresh or verify the table above (no API keys required):

```bash
node scripts/update-models.mjs          # update README.md from pinned and latest CLIs
node scripts/update-models.mjs --check  # exit 1 if README.md is out of date
node scripts/update-models.mjs --json   # print resolved CLI defaults as JSON
```

### Cybersecurity models and trusted-access programs

Frontier coding models enforce real-time cybersecurity safety classifiers or refusal filters on
standard API keys, while each provider gates its unrestricted or specialist cyber models behind a
verified-defender program:

| Provider | Trusted Cyber Program | Best Model (With Program) | Best Model (No Program, Guardrailed) | Highest Model (No Program, No Cyber Guardrails) |
|---|---|---|---|---|
| **Anthropic** | Cyber Verification Program (CVP) | `claude-mythos-5-2` (Specialized/Red) · `claude-opus-5-6` (Defense) | `claude-opus-5-6` | `claude-opus-4-8` |
| **Google** | Fairwind / Fairwind Beacon | `Gemini Titanium` (Beacon) · `gemini-4-carbon-cyber-permissive` (Fairwind) | `gemini-4-carbon` | `gemini-4-hydrogen` |
| **OpenAI** | Trusted Access for Cyber (TAC / Daybreak) | `gpt-6.2-cyber` / `gpt-6.3-astra` (Daybreak Red) · `gpt-6.2-sol` (Daybreak Blue) | `gpt-6.3-astra` | `gpt-5.2` |

- **Anthropic:** `5.x` and `Fable` models run real-time cyber classifiers that auto-route flagged turns
  to `claude-opus-4-8` (`claude-opus-5-6` trips less aggressively on defensive code audits than
  `claude-fable-5-2`).
- **Google:** `Gemini Titanium` and `gemini-4-carbon-cyber-permissive` require Google Cloud / Vertex AI
  allowlisting under Fairwind. This tool's Gemini runner (`scripts/gemini-config.mjs`) enforces an
  AI Studio `GEMINI_API_KEY`, where `gemini-4-carbon` is the strongest guardrailed model and
  `gemini-4-hydrogen` is the highest model below DeepMind's *Cyber Uplift Level 1* CCL threshold.
- **OpenAI:** Models from `gpt-5.3-codex` onward carry OpenAI's High/Critical cyber refusal stack
  (`gpt-6.3-astra` can refuse sensitive repos outright without **Daybreak Red**, while **Daybreak Blue**
  relaxes defensive refusals up to `gpt-6.2-sol`). `gpt-5.2` is the highest active API model below
  that refusal stack (`gpt-5.2-codex` was retired in July 2026). Baseline anti-malware terms still
  apply across all hosted APIs.

## Gemini

Opt in with the `gemini` workflow input or `AGENTS=gemini` locally. The default model is
`gemini-4-carbon` (maximum reasoning depth); override it with `gemini-model` / `GEMINI_MODEL`, for
example [`gemini-4-neon`](https://ai.google.dev/gemini-api/docs/models/gemini-4-neon) (fast,
cost-efficient frontier reasoning) or `gemini-4-hydrogen` to stay below DeepMind's Cyber Uplift
Level 1 guardrails (see [Cybersecurity models](#cybersecurity-models-and-trusted-access-programs)).
Set `GEMINI_API_KEY` in the calling repo's secrets or your local environment; `gemini-4-carbon` and
`gemini-4-neon` require a billing-enabled (paid-tier) AI Studio API key and are not available on
the free tier.

Install `npm i -g @google/gemini-cli` (CI pins `0.74.1`; Node 20+ required) for local runs.
CI installs the security settings as root-owned `/etc/gemini-cli/security-review.json`.
The runner verifies the settings and their permissions before passing `--skip-trust` for
its temporary worktree. A user-owned temp file is not a valid Gemini system settings file.

For local Linux runs, install the same settings once (repeat after updating this tool):

```bash
node scripts/gemini-config.mjs > /tmp/gemini-security-review.json
sudo install -d -o root -m 0755 /etc/gemini-cli
sudo install -o root -m 0644 /tmp/gemini-security-review.json /etc/gemini-cli/security-review.json
```

On macOS, `/etc` is a symlink to `private/etc` (which fails ancestor symlink checks), so the runner
defaults to `/private/etc/gemini-cli/security-review.json`:

```bash
node scripts/gemini-config.mjs > /tmp/gemini-security-review.json
sudo install -d -o root -m 0755 /private/etc/gemini-cli
sudo install -o root -m 0644 /tmp/gemini-security-review.json /private/etc/gemini-cli/security-review.json
```

On Windows, install the output of `node scripts/gemini-config.mjs` at
`C:\ProgramData\gemini-cli\security-review.json` using an administrator session, with
Administrators/SYSTEM ownership and write access restricted to administrators on the file
and its parent directories. `SECREVIEW_GEMINI_SETTINGS_PATH` can select another securely
installed path. Missing, insecure, or outdated settings stop the run before Gemini starts.

CI pins the CLI via `gemini-cli-version` (default `0.74.1`). Google has transitioned individual
Gemini CLI workflows to Antigravity (`agy`) and notes that `@google/gemini-cli` is not optimized
for Gemini 4 models, so this integration remains experimental (running `@google/gemini-cli` with a
paid-tier `GEMINI_API_KEY`). It uses `--approval-mode auto_edit` with
file reading, search and editing tools only. System settings disable hooks, MCP, extensions,
skills, subagents and local `.env` loading. Like Claude Code, it cannot run tests.
It produces a `gemini` PR, findings report, SARIF category and log artifact through the same
publisher as the other agents. `STREAM_LOGS` also enables sanitized live progress for Gemini. If Gemini exits successfully
without a complete findings report and SARIF, the tool resumes that session once to finish the
files, using only the time remaining in the original agent timeout. Both attempts stay in the
same log artifact. Incomplete output after that continuation still fails the review.

```bash
AGENTS=gemini GEMINI_API_KEY=... node scripts/security-review.mjs path/to/repo
```

## OpenRouter

Opt-in and experimental. Tick `openrouter` and optionally set `openrouter-model` (default `z-ai/glm-5.3`) to run
that model through Claude Code, pointed at OpenRouter's Anthropic-compatible endpoint with the same
edit-only tools. The PR, branch and code scanning category are named `openrouter`. One model per run.

- The model must support tool use. If it doesn't write a report with a Coverage section, no PR is opened.
- Use an OpenRouter key with a spend limit; there is no budget cap here.
- Add the `:floor` suffix to the model slug you choose (for example `z-ai/glm-5.3:floor`) and OpenRouter routes
  to the cheapest provider for that model.
- **Cost is mostly input tokens.** An agent re-sends its whole conversation every turn, so a whole-repo review is
  millions of input tokens and only tens of thousands of output tokens. The estimate Claude Code prints is at
  Claude's prices, not the model's. Caching is what brings input down (Z.AI reads cost about a fifth), and it only
  hits when each turn goes to the same provider: the agent sends a per-run `x-session-id` for that. Check the
  Activity page of your OpenRouter account for `cached_tokens` per request. In your account's privacy settings you
  can also allow only the provider whose cache you want.
- OpenRouter answers `402 â€¦ would exceed your available credits` when a request's reserved cost (output cap
  times price, plus requests in flight) is more than the balance. Add credits, or lower `openrouter-max-output-tokens`.
- Claude Code does not recognise most OpenRouter model ids and warns `unrecognized_model`; it then assumes a
  200k context window. That is harmless, and `openrouter-max-context-tokens` corrects it.
- Not yet verified against every Claude Code release. Existing agents are unaffected.
- Locally: `AGENTS=openrouter OPENROUTER_API_KEY=... OPENROUTER_MODEL=vendor/model node scripts/security-review.mjs`.

## Live progress

By default an agent's own output goes to a file (uploaded as the `security-review-<agent>-log` artifact), so the
job log shows only `[agent] reviewingâ€¦` until the end. Tick `stream-logs` (or set `STREAM_LOGS=1` locally) to run
Claude Code with `--output-format stream-json --verbose`, or Gemini with `--output-format stream-json`,
and print one line per tool call for the `claude`, `openrouter` and `gemini` agents, for example `[openrouter] Read apps/dotnet/src/Core/BackupManager.cs`, plus API retries and a
final line with turns, time and cost for Claude. Gemini prints session start, tool names and paths,
generic warnings/errors, and a final tool-call count and duration; error details stay in its log artifact.
Codex already prints live through its action.

- **Only the tool and the path or pattern it was pointed at are printed.** Never the model's text, its reasoning, tool
  results or file contents, so unfixed findings do not appear in a public job log as they are made. The full stream
  still goes to the agent's log file.
- Off by default. `--output-format stream-json --verbose` changes only what Claude Code prints, not what it sends.
- The cost Claude Code reports is an estimate at Claude's prices, so it is shown only for the `claude` agent.

## Run locally

Requires Node 18+, git, an authenticated `gh`, and the CLIs you want to run
(`npm i -g @anthropic-ai/claude-code @openai/codex`). Works on Windows, macOS and Linux.

```bash
AGENTS=claude ANTHROPIC_API_KEY=... node scripts/security-review.mjs path/to/repo
```

The wrapper scripts check the prerequisites and your keys, then call the same script. They read keys
from the environment or a git-ignored `.env` (copy [`.env.example`](.env.example); variables already
set in your shell win). `AGENTS` defaults to `claude openrouter`, and `OPENROUTER_MAX_TURNS` to `60`.
`PATH`, `HOME`, `NODE_*`, `GIT_*`, `LD_*`, `DYLD_*` and shell-startup variables are ignored in `.env`
(with a warning), since a `.env` from someone else could otherwise run code; set them in your shell.
Pass `-h` / `--help` for usage.

```bash
scripts/run-local.sh [repo-path]        # Linux, macOS
```

```powershell
.\scripts\run-local.ps1 [repo-path]     # Windows PowerShell
```

| Env var | Default | Notes |
|---|---|---|
| `AGENTS` | `claude codex` | Space-separated. Agents without a CLI or key are skipped. |
| `BASE_BRANCH` | origin's default branch | |
| `GEMINI_MODEL` | `gemini-4-carbon` | Model for the opt-in `gemini` agent. |
| `CLAUDE_MODEL` | `claude-opus-5-6` | Model for the `claude` agent. |
| `CODEX_MODEL` | `gpt-6.3-astra` | Model for the `codex` agent. |
| `OPENROUTER_MODEL` | `z-ai/glm-5.3` | Model for the `openrouter` agent (which is not in the default `AGENTS`). |
| `OPENROUTER_AUTO_COMPACT_WINDOW` / `OPENROUTER_MAX_TURNS` | `100000` / none | Passed to Claude Code as `CLAUDE_CODE_AUTO_COMPACT_WINDOW` / `--max-turns`. |
| `OPENROUTER_MAX_OUTPUT_TOKENS` / `OPENROUTER_MAX_CONTEXT_TOKENS` | `16000` / unset | Passed to Claude Code as `CLAUDE_CODE_MAX_OUTPUT_TOKENS` / `CLAUDE_CODE_MAX_CONTEXT_TOKENS`. |
| `DRAFT` | `1` | `0` for ready-for-review PRs. |
| `PR_TITLE_PREFIX` | `fix(security)` | PR titles and commits read `<prefix>: apply <agent> security review findings`, so repos that check Conventional Commit titles accept them. |
| `REPORT_DIR` | `security-reviews` | Where the report is committed. |
| `AGENT_TIMEOUT_MIN` | `60` | |
| `SARIF_DIR` | the run's temp dir | Where `<agent>.sarif` is written. |

Agent logs are kept in a `secreview-*` temp directory, printed at the end. In CI they're uploaded as
the `security-review-<agent>-log` artifact.

Agent subprocesses get only their own provider's credentials, not the GitHub tokens or other providers'
keys. That is environment filtering, not isolation: credential files, an SSH agent and other secrets you
put in the environment are still reachable. `REPORT_DIR` must stay inside the worktree and is refused if
any part of it is a symbolic link.

Local runs write the SARIF but don't upload it. To upload one by hand (needs `security-events` access):

```bash
gh api repos/OWNER/REPO/code-scanning/sarifs -f commit_sha=$(git rev-parse origin/main) -f ref=refs/heads/main -f sarif=$(gzip -c claude.sarif | base64 -w0)
```

## Caveats

- **Public repos:** a PR listing unfixed vulnerabilities is public as soon as it opens, and so are the
  agent log artifacts. Code scanning alerts stay private, but the PRs don't; use this on private repos.
- PRs opened with `GITHUB_TOKEN` don't trigger other workflows (e.g. tests). Use a GitHub App token or a
  PAT if you need that.
- Cost scales with repo size Ã— number of agents. There is no budget cap; only the per-agent timeout.

## License

Copyright 2026 Shazron Abdullah. Licensed under the [Apache License, Version 2.0](LICENSE).
Each source file carries the standard Apache-2.0 header with `SPDX-License-Identifier: Apache-2.0`.
