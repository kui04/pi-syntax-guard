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

Requires pi 1.6 or newer (the extension reads settings through `SettingsManager`) and either pi's compiled binary
(Bun) or Node.js 22.19+. On a platform without a language-pack binding (for example Termux or FreeBSD) the extension
still loads, reports itself as unavailable, and leaves every call alone.

## How it works

The extension listens to the `tool_call` event:

1. A `write` call carries the whole file, so the guard parses `content` directly.
2. An `edit` call is replayed in memory against the file on disk, then the predicted result is parsed. The replay
   mirrors pi's edit rules: every `oldText` must match exactly, uniquely, and without overlapping another edit.
3. A parse that reports an error or a missing node blocks the call. The block reason names the file, the line, the
   column, and the offending text, and the file on disk stays untouched.
4. A `.json` file that fails the strict grammar is retried with `json5`, so comments and trailing commas in
   `tsconfig.json` and similar files stay valid. A real JSON error fails both grammars and is still blocked.

The guard fails open. A language outside the allowlist, a call it cannot predict, a file it cannot read, a file above
the size limit, or a missing grammar lets the call through. Only a completed parse with a proven fault blocks.

## Configuration

Settings live under the `syntax-guard` key in `settings.json` (global, or project `.pi/settings.json` with project
trust). Every field is optional:

```json
{
    "syntax-guard": {
        "enabled": true,
        "autoWarm": true,
        "languages": ["typescript", "tsx", "javascript", "python", "json"],
        "warmLanguages": ["typescript", "python"],
        "exclude": ["**/*.generated.ts", "docs/**"],
        "maxFileBytes": 2000000,
        "parseTimeoutMs": 2000
    }
}
```

| Field            | Default                     | Meaning                                                                             |
| ---------------- | --------------------------- | ----------------------------------------------------------------------------------- |
| `enabled`        | `true`                      | `false` disables the guard for the session.                                         |
| `languages`      | 25 built-in languages       | Complete replacement for the checked set. Unknown names are dropped with a warning. |
| `autoWarm`       | `true`                      | Warm `warmLanguages` in a worker when a session starts.                             |
| `warmLanguages`  | `languages`, or 12 defaults | Grammars to download and load. `[]` opts out.                                       |
| `exclude`        | `[]`                        | minimatch patterns, relative to the session cwd, that stay unchecked.               |
| `maxFileBytes`   | `2000000`                   | Larger candidate content is not parsed.                                             |
| `parseTimeoutMs` | `2000`                      | A parse that exceeds this budget is abandoned.                                      |

Built-in languages: `typescript`, `tsx`, `javascript`, `python`, `rust`, `go`, `java`, `c`, `cpp`, `csharp`, `ruby`,
`php`, `bash`, `lua`, `swift`, `kotlin`, `json`, `yaml`, `toml`, `css`, `html`, `vue`, `svelte`, `nix`.

`sql` is not checked by default: no single grammar accepts PostgreSQL dollar quoting and T-SQL syntax together, so
checking `.sql` files would block valid writes. Add `"sql"` to `languages` to opt in.

## Grammars

A grammar must be cached on disk before the guard can use it. `tool_call` never downloads: a network fetch there would
stall the agent turn. Warm-up runs in a worker thread instead, and the first one on a machine fetches a 23.7 MB platform
bundle, then extracts only the requested grammars (JSON is 20 KB, TypeScript 1.8 MB, Rust 2.4 MB). The cache is shared
across projects, so the cost is paid once per machine.

Commands:

- `/syntax-guard status` prints the effective language list, cached grammars, and warm list.
- `/syntax-guard warm [language...]` warms the named languages, or the configured warm list.

## Limitations

- Grammar errors only. The guard does not type check, resolve imports, or run linters.
- Fuzzy edit matches are not replayed. When an `oldText` only matches after pi's whitespace and quote normalization, the
  call is allowed unchecked rather than predicted.
- Markdown, lockfiles, and every language outside the allowlist are never parsed.
- Two `edit` calls that touch the same file in one assistant message are each predicted against the file as it is on
  disk. If the first leaves the file unparsable and only the second completes it, the first can be blocked. Batch
  changes to one file into a single `edit` call.
- A guard bug never blocks a call: it is reported once as `internal-error` and the call runs unchecked.
- The extension runs under both pi's compiled binary (Bun) and the npm package (Node >= 22.19).

## Development

The repository uses [devenv](https://devenv.sh) for the toolchain, pnpm for dependencies, and git hooks for formatting,
linting, type checking, and tests.

```bash
devenv shell                      # node, pnpm, git hooks
pnpm install                      # after changing package.json
pnpm verify                       # prettier check, eslint, tsc, vitest
```

Native integration tests skip unless a grammar is cached. Warm one first:

```bash
node -e 'require("@xberg-io/tree-sitter-language-pack").prefetch(["typescript"])'
```

## License

MIT
