# Agent Guidelines

## Workflow Rules

- **Do all work in a git worktree:** Never edit files or commit directly on `main`. Create a dedicated worktree branched off `origin/main` for every task (for example under `.worktrees/<slug>`, which is gitignored, or an external directory):

  ```bash
  git fetch origin
  git worktree add .worktrees/<slug> -b <type>/<short-description> origin/main
  ```

  Clean up the worktree after its PR merges (`git worktree remove .worktrees/<slug>`).
- **All changes require a Pull Request:** Every change—code, workflows, tests, or documentation—must go through a PR targeting `main`. Never push directly to `main`.
- **Use Conventional Commits for commit titles and PR titles:** Format every commit title and PR title as `<type>[optional scope]: <description>` following [Conventional Commits](https://www.conventionalcommits.org/) (for example `feat:`, `fix:`, `fix(security):`, `docs:`, `ci:`, `test:`, `refactor:`, `chore:`), using lowercase imperative phrasing with no trailing period.

## Repository Notes

- **Runtime:** Node.js 18+ ESM (`scripts/*.mjs`) with zero third-party runtime dependencies.
- **Tests:** Run `node --test "scripts/*.test.mjs"` before opening a PR.
- **License headers:** Include the standard Apache-2.0 header (`Copyright 2026 Shazron Abdullah` and `SPDX-License-Identifier: Apache-2.0`) on new source scripts and workflow files.
- **No secrets:** Never commit `.env` files or configure provider API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`) on this repository (enforced by `.github/workflows/no-secrets.yml`).
