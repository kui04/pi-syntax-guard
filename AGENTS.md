# AGENTS.md

Pi extension that blocks a `write` or `edit` tool call when the result would not parse. Grammars come from
`@xberg-io/tree-sitter-language-pack`, a native module that Pi loads in-process under Bun.

## Environment

- Run commands in the devenv shell. The pre-commit hooks need it: `devenv shell -c "<command>"`.
- Dependencies come from pnpm: run `pnpm install` in the shell after you change `package.json`. Never swap in npm or
  yarn; the lockfile is `pnpm-lock.yaml`.
- Before you report done, run the gate that CI runs:

    ```bash
    devenv shell -c "pnpm verify"
    ```

    It runs prettier check, eslint, `tsc --noEmit`, and vitest. Run a single test file with
    `devenv shell -c "pnpm vitest run tests/<file>"`.

- Do not hand-edit `.devenv/`, `.pre-commit-config.yaml`, or `pnpm-lock.yaml`. Regenerate them with devenv and pnpm.
- Native integration tests skip unless a grammar is cached. Warm one to run them locally:
  `node -e 'require("@xberg-io/tree-sitter-language-pack").prefetch(["typescript"])'. CI does this before `pnpm verify`.

## Guard invariants

- The effective allowlist is `syntax-guard.languages`; `BUILTIN_LANGUAGES` only supplies the default. Never treat the
  built-in list as the source of truth.
- Fail open when the language is unsupported, the parser is not cached, or the file cannot be read. Only a parse
  result with an error or a missing node blocks a call, and the block reason must name file, line, and column.
- Never download a grammar inside `tool_call`; a network fetch there stalls the agent turn. Warm parsers from
  `session_start` instead.
- Treat a blocked call as a normal tool result: return `{ block: true, reason }` and leave the file untouched.
- The extension runs under two hosts: the compiled `pi` binary (Bun) and the npm package (Node >= 22.19). Use `node:`
  built-ins only, never Bun-specific APIs, and keep the warm-up worker a plain `.mjs` file: jiti does not transpile worker
  entry points.

## Commits

- Write commit messages in the conventional commits format, all lowercase, in english. When the body exceeds one
  line, use an unordered list. Keep the whole project in english.

## Documentation

- Do not cite untracked, deleted, or temporary files (such as scratchpads or deleted implementation plans) in
  comments, docstrings, or commit messages. Write self-contained rationale instead.
- Update documentation, code comments, and references when code changes, and remove obsolete references promptly.
