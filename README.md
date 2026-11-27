# pi-syntax-guard

A [Pi](https://pi.dev) extension that blocks `write` and `edit` tool calls whose result would not parse. Parsing uses
tree-sitter grammars from [`@xberg-io/tree-sitter-language-pack`](https://github.com/xberg-io/tree-sitter-language-pack),
so one dependency covers the common languages without a compiler toolchain.

## Install

```bash
pi install npm:pi-syntax-guard
```

Try it for one session without installing:

```bash
pi -e npm:pi-syntax-guard
```

## How it works

The extension listens to the `tool_call` event:

1. `write` calls carry the complete file, so the guard parses `content` directly.
2. `edit` calls are applied in memory to the current file, then the predicted result is parsed.
3. A parse that reports an error or a missing node blocks the call. The block reason names the file, the line, and the
   column, and the file on disk stays untouched.

The guard fails open. An unsupported language, an uncached parser, or an unreadable file lets the call through.

## Development

The repository uses [devenv](https://devenv.sh) for the toolchain, pnpm for dependencies, and git hooks for formatting,
linting, type checking, and tests.

```bash
devenv shell                      # node, pnpm, git hooks
pnpm verify                       # prettier check, eslint, tsc, vitest
```

## License

MIT
