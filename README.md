# sync-harnesses

[![Discussions](https://img.shields.io/badge/GitHub-Discussions-9cff48?style=flat-square&logo=github&logoColor=black)](https://github.com/dadg-tech/sync-harnesses/discussions) [![Support via Tribute](https://img.shields.io/badge/Support-Tribute-22b8ff?style=flat-square&logo=telegram&logoColor=white)](https://web.tribute.tg/d/WNc)

> **Free, zero-dependency & open-source — install it and never hand-copy AI configs again!** Ideas for new harnesses or bugs? Jump into [Discussions](https://github.com/dadg-tech/sync-harnesses/discussions).

Idempotent, zero-dependency sync of AI coding-agent rules and MCP server configurations across Claude Code, Codex, Cursor, OpenCode, and similar tools.

One config and a folder of Markdown rules are the source of truth. `sync-harnesses` writes managed blocks into each harness's files, shows a unified diff for drift in dry-run mode, and leaves everything outside those blocks untouched.

## Features

- **Shared rules**: Markdown rule fragments synced into `AGENTS.md`, `CLAUDE.md`, per-rule Cursor files, or any other file, wrapped in HTML comment markers.
- **MCP servers**: One server list synced to OpenCode (`mcp`), Claude Code and Cursor (`mcpServers`), and Codex TOML (`config.toml`).
- **Safe by default**: `--check` is a dry run that prints a unified diff and exits `1` on drift. `--apply` only changes bytes inside managed blocks or configured MCP entries.
- **Idempotent**: A second `--apply` or `--check` after convergence is a byte-for-byte no-op.
- **Formatting-preserving JSON**: Inserting new MCP servers edits the JSON text in place; unrelated keys, indentation, and ordering stay intact.
- **Zero runtime dependencies**: Node.js >= 20, ESM, standard library only.
- **Starter config**: `--init` creates a working config and example rule.

## Quick start

```sh
# 1. Create a starter config and example rule at the default location
#    (~/.config/sync-harnesses/config.json and rules/ next to it)
node bin/sync-harnesses.mjs --init

# 2. Preview drift: prints unified diffs, exits 1 when anything is out of sync
node bin/sync-harnesses.mjs --check

# 3. Apply changes idempotently
node bin/sync-harnesses.mjs --apply
```

To keep the config in a project instead, pass the same explicit `--config` path to every command:

```sh
node bin/sync-harnesses.mjs --init --config ./sync-harnesses.config.json
node bin/sync-harnesses.mjs --check --config ./sync-harnesses.config.json
node bin/sync-harnesses.mjs --apply --config ./sync-harnesses.config.json
```

`--apply` is the default when no mode flag is passed. To install the `sync-harnesses` command on your `PATH`, run `npm link` in this repository (or `npm install -g .`).

## Examples

[`examples/sync-harnesses.config.json`](./examples/sync-harnesses.config.json) and [`examples/rules/`](./examples/rules/) show a complete setup:

- `team-conventions.md` is synced into `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, and `~/.config/opencode/AGENTS.md`.
- `mcp-usage.md` is synced into a Cursor rule file (`~/.cursor/rules/mcp-usage.mdc`) and, when `~/.gemini` already exists, into `~/.gemini/GEMINI.md`.
- Two MCP servers (`filesystem`, `local-db`) are synced to OpenCode, Codex, Claude Code, and Cursor.

Preview the example against a throwaway home directory:

```sh
HOME="$(mktemp -d)" node bin/sync-harnesses.mjs --check --config examples/sync-harnesses.config.json
```

A rule file without markers is wrapped in default markers:

```md
<!-- sync-harnesses:team-conventions:start -->
# Team conventions

- Keep pull requests small and focused.
<!-- sync-harnesses:team-conventions:end -->
```

### Optional model-specific instructions for Codex

The [Astra example](./examples/astra-primary.config.json) adds a [rule for GPT-6.3 Astra as the primary agent](./examples/rules/astra-primary.md) to Codex only. It lets the primary agent choose when to delegate and asks it to verify the result. Other models and subagents keep their usual workflow.

The CLI writes the same text regardless of the active model. The agent evaluates the condition, so use this pattern for workflow preferences only. Keep mandatory controls in the harness.

Try it in an isolated home directory. The first check should report drift and the last should pass.

```sh
(
  export HOME="$(mktemp -d)"
  config=examples/astra-primary.config.json
  node bin/sync-harnesses.mjs --check --config "$config"
  node bin/sync-harnesses.mjs --apply --config "$config"
  node bin/sync-harnesses.mjs --check --config "$config"
)
```

## Configuration

Config file resolution, highest priority first:

1. `--config <path>`
2. `$SYNC_HARNESSES_CONFIG`
3. `~/.config/sync-harnesses/config.json`

Relative `rulesDir` and target paths in the config resolve against the config file's directory; a relative rule `source` resolves against `rulesDir`. `--rules-dir` resolves against the current working directory. Leading `~` and `${VAR}` references are expanded in path fields; undefined variables are left literal. MCP server `command`, `args`, and `env` values are written verbatim, with no interpolation.

### Top-level fields

| Field | Type | Description |
| --- | --- | --- |
| `rulesDir` | string | Directory for relative rule sources. Default `"./rules"`. Overridable with `--rules-dir` or `$SYNC_HARNESSES_RULES_DIR`. |
| `rules` | array | Rule definitions, see below. |
| `mcp` | object | MCP server definitions and target files, see below. |

At least one rule or MCP server is required. Unknown keys are rejected so typos fail loudly.

### Rules

```json
{
  "id": "team-conventions",
  "source": "team-conventions.md",
  "startMarker": "<!-- sync-harnesses:team-conventions:start -->",
  "endMarker": "<!-- sync-harnesses:team-conventions:end -->",
  "targets": [
    "~/.claude/CLAUDE.md",
    { "path": "~/.gemini/GEMINI.md", "optional": true }
  ]
}
```

| Field | Description |
| --- | --- |
| `id` | Required. Matches `[A-Za-z0-9][A-Za-z0-9._-]*`, unique per config. |
| `source` | Markdown source relative to `rulesDir`. Default `<id>.md`. If the source contains the configured markers, only the marked block is used; otherwise the plain Markdown is wrapped in the markers. |
| `startMarker`, `endMarker` | Optional pair of custom markers. Default `<!-- sync-harnesses:<id>:start -->` and `<!-- sync-harnesses:<id>:end -->`. |
| `targets` | Non-empty array of target paths. An entry is either a path string or `{ "path": "...", "optional": true }`. |

Rules that list the same target file are grouped: blocks are applied in config order and the file is reported once. For shared targets, a path is treated as optional only when every rule marking it optional.

An `optional` target is skipped when the target file does not exist and its parent directory does not exist. This lets a config list rules for tools that are not installed without creating directories for them.

### MCP servers and targets

```json
{
  "mcp": {
    "servers": {
      "filesystem": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/project"],
        "env": { "LOG_LEVEL": "info" }
      }
    },
    "targets": [
      { "type": "opencode", "path": "~/.config/opencode/opencode.json" },
      { "type": "codex", "path": "~/.codex/config.toml" },
      { "type": "claude-code", "path": "~/.claude.json" },
      { "type": "cursor", "path": "~/.cursor/mcp.json" }
    ]
  }
}
```

- `servers` maps server name to `{ command, args?, env? }`. `command` is required; `args` is an array of strings; `env` maps names to strings.
- `targets` is a non-empty array of `{ type, path, optional? }`. `type` is one of `opencode`, `codex`, `claude-code`, `cursor`.

| `type` | Typical path | What is written |
| --- | --- | --- |
| `opencode` | `~/.config/opencode/opencode.json` | `mcp.<name>` entries shaped `{ enabled: true, type: "local", command: [command, ...args], environment? }`. |
| `claude-code` | `~/.claude.json` or a project `.mcp.json` | `mcpServers.<name>` entries shaped `{ command, args?, env? }`. |
| `cursor` | `~/.cursor/mcp.json` | `mcpServers.<name>` entries shaped `{ command, args?, env? }`. |
| `codex` | `~/.codex/config.toml` | `[mcp_servers.<name>]` (and optional `[mcp_servers.<name>.env]`) tables inside a `# sync-harnesses:mcp:start` / `# sync-harnesses:mcp:end` block. |

Empty `args` and `env` fields are omitted in generated entries.

### What is managed

**Markdown rule targets**

- The block from `startMarker` through `endMarker` is replaced in place. All bytes before and after the markers are preserved.
- Missing blocks are appended after a blank line, separated from the existing content.
- Duplicate copies of a managed block are removed, keeping the first position.
- Malformed markers (a start without an end, an end before a start, or an unterminated duplicate) are reported as an error and the file is left untouched.

**JSON MCP targets (`opencode`, `claude-code`, `cursor`)**

- Only configured server names are managed. Other top-level keys and other server entries are preserved.
- If every configured entry already matches semantically, the file is left byte-for-byte unchanged, regardless of key order or whitespace.
- If all configured servers are new and the container object (`mcp` or `mcpServers`) exists, entries are inserted textually, preserving the file's indentation, key order, and formatting.
- If an entry is stale or the container is missing, the file is rewritten as JSON using the detected indentation, preserving all other keys and values. Invalid JSON or a non-object container is reported as an error.
- OpenCode config files are parsed as strict JSON, not JSONC. Comments or trailing commas cause an "invalid JSON" error and the file is left untouched; remove them before syncing (or manage that file outside `sync-harnesses`).

**Codex TOML targets**

- Only the block between `# sync-harnesses:mcp:start` and `# sync-harnesses:mcp:end` is managed. Everything outside it is preserved.
- If the file already contains an unmanaged `[mcp_servers.<name>]` table header or `mcp_servers.<name>...` dotted key for a configured server outside the managed block (whether or not a managed block exists), the target errors instead of producing duplicate TOML entries. Move that entry into the managed block or remove it.

## CLI reference

```text
sync-harnesses [--check | --apply] [--config <path>] [--rules-dir <path>]
sync-harnesses --init [--config <path>]
sync-harnesses --help
```

| Flag | Description |
| --- | --- |
| `--check` | Dry run. Prints `CHANGED <path>` plus a unified diff for each drifted target, or `OK      <path>`. Writes nothing. Exits `1` when any target is out of sync or errors. |
| `--apply` | Writes changes idempotently. Prints `UPDATED` / `UNCHANGED` lines and a summary. Default when no mode flag is given. |
| `--init` | Creates a starter config and example rule. Refuses to overwrite an existing config and keeps an existing rule file. |
| `--config <path>` | Config file path. Also accepts `--config=<path>`. |
| `--rules-dir <path>` | Overrides `rulesDir` from the config. Also accepts `--rules-dir=<path>`. |
| `-h`, `--help` | Prints usage and exits `0`. |

| Environment variable | Description |
| --- | --- |
| `SYNC_HARNESSES_CONFIG` | Default config file path when `--config` is not passed. |
| `SYNC_HARNESSES_RULES_DIR` | Default rules directory override when `--rules-dir` is not passed. |

| Exit code | Meaning |
| --- | --- |
| `0` | Success, or everything already in sync. |
| `1` | Drift or target errors from `--check`; target errors from `--apply`. |
| `2` | Usage, config, or rule-source errors. |

## Testing

```sh
npm test
```

Tests use Node's built-in test runner and temporary directories under `os.tmpdir()`. They cover unit behavior for diffs, marker blocks, JSON editing, config validation, and each MCP target format, plus real CLI runs proving drift detection, convergence, idempotent re-application, preservation of unrelated user content, optional targets, `--init`, and the shipped example config. The CI workflow runs `npm test` on Node 20 and Node 22.

## License

[MIT](./LICENSE)

---

## More from DADG Labs

- [LocalLLMBar](https://github.com/dadg-tech/LocalLLMBar) — Monitor and unload local LLMs on Apple Silicon
- [MicPin (SteadyMic)](https://github.com/TaWerKa111/MicPin) — Keep your preferred mic selected when AirPods connect
- [handy-ru-mlx](https://github.com/dadg-tech/handy-ru-mlx) — Local Russian dictation on Apple Silicon
- [local-kb](https://github.com/dadg-tech/local-kb) — Local knowledge base for coding agents
- [Check-in MCP](https://github.com/dadg-tech/checkin-mcp) — Read-only MCP access to your Check-in garage
- [Корзина](https://github.com/dadg-tech/vkusvill-codex-marketplace) — Grocery lists and shopping comparisons in Codex

[All DADG Labs projects](https://dadg-tech.github.io)

## Support

**sync-harnesses** is free and open-source — use it freely across all your coding agents.

If it keeps your setup sane and saves time, you can buy me a coffee via **[Tribute](https://web.tribute.tg/d/WNc)** ([open in Telegram](https://t.me/tribute/app?startapp=dWNc)) ☕

## Preview a sync

Run `sync-harnesses --plan --config config.json` to get a `sync-plan/v1` JSON report.
Each target has a path, kind and status. The report omits file contents.
Exit 0 means the plan is valid, including when changes are pending.
Exit 1 indicates a target error. Exit 2 indicates a configuration or usage error.

The default apply mode checks all targets before writing. A planning error skips every write.
A later I/O failure triggers rollback. Symbolic link targets fail planning.
Check mode hides MCP diffs and rule files with common credential markers.
Use plan mode when arbitrary rule text must remain private.

## Recover a sync

Apply compares the target content against the plan before each write.
On failure it reverses completed writes in reverse order. It skips conflicting edits and continues restoring other files.
Run `sync-harnesses --recover --config config.json` to restore the previous managed entries.
Use the same config path and home directory. A no-op apply leaves the recovery point intact.
If a managed entry changed by hand, resolve the conflict before retrying.
Unmanaged JSON values survive recovery, though formatting can change.
If apply collapsed duplicate blocks, recovery needs the unchanged output to restore their original positions.

The latest recovery journal for each config path lives in `~/.local/state/sync-harnesses`.
It has mode 0600 inside a directory with mode 0700 on POSIX.
It can contain prior MCP credential values. Keep this directory private.

## Role profiles

Run sync-harnesses --profile review NEW_DIRECTORY or choose development.
Inspect the generated config with --plan --config NEW_DIRECTORY/config.json.
This creates instruction templates only. Check discovery paths in each installed client.
Pass --apply explicitly in automation. SYNC_HARNESSES_NEXT=1 previews the next major default of plan.
The built-in --hook=verify rereads targets after apply. --no-hooks disables it.
No shell commands are accepted as hooks.
