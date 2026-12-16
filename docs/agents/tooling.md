# Agent tooling

Everything on this page is optional. None of it is needed to build, test, or contribute to Threadbase Mobile — it is the AI-assistant tooling this repo expects, declared in config so your agent can pick it up instead of you wiring it by hand.

## Claude Code

This repository enables no Claude plugins or third-party marketplaces by default. Project-specific skills under `.claude/skills/` load without installation (local iOS shipping, opt-in EAS shipping, the fastlane fallback, Cloudflare tunnel setup, and this repo's halves of the add-provider and integration-by-batches workflows, the latter also callable as `threadwave-mobile`). Expo framework guidance and UI design guidance belong in repository documentation or user-level tooling instead of the project skill catalog.

### Shared skills plugin (optional)

The cross-repo workflows are published once, by the `threadbase-skills` plugin in the [`RonenMars/threadbase`](https://github.com/RonenMars/threadbase) umbrella repo:

```
/plugin marketplace add RonenMars/threadbase
/plugin install threadbase-skills@threadbase
```

That gives `threadbase-skills:add-provider` and `threadbase-skills:integration-by-batches`. The repo-specific `add-provider-mobile` and `integration-by-batches-mobile` skills are named differently on purpose, so they never shadow the shared ones, and each tells the agent to read its shared counterpart first. If you change the add-provider steps, update the matching skills in `threadbase-streamer` and `threadbase-scanner` in the same change set.

Codex cannot install the plugin, so `.agents/skills/add-provider`, `.agents/skills/integration-by-batches` and `.agents/skills/threadwave` are a verbatim mirror of it, written by the umbrella's `scripts/sync-agents-skills.sh`. The `Skills mirror` workflow fails a PR if the mirror differs from the umbrella commit pinned in `.github/workflows/skills-mirror.yml`. Never hand-edit those three directories.

## MCP servers in this repo

There is no single MCP file every agent reads, and `.agents/` is not one either: that directory holds **skills** (Codex and the skills-mirror), not MCP servers. This repo declares its secret-free servers in `.mcp.json`, and only repeats them where a runtime can't read that file, so a session started here — Claude Code, Cursor, Codex, Copilot, or Grok — picks them up without a user-scope install.

| Server | Purpose |
|---|---|
| `android-skills` | `npx android-skills-mcp` (Android / Compose guidance). Project-only; not user-scope. |
| `firebase` | Homebrew `firebase mcp` (QA / App Distribution / project listing). Auth is the CLI login, not a repo secret. |
| `playwright` | Browser automation |

| Agent | Project file |
|---|---|
| Claude Code, VS Code Copilot, Copilot CLI | `.mcp.json` |
| Cursor, Grok | `.cursor/mcp.json`, a symlink to `.mcp.json` |
| Codex | `.codex/config.toml`, a separate TOML copy: keep its servers in step with `.mcp.json` |

Grok also reads `.mcp.json` directly, but not once its Claude import prompt has been imported or dismissed, so keep the symlink.
On Windows without symlink support (`core.symlinks=false`), Git checks `.cursor/mcp.json` out as a plain text file that Cursor and Grok can't read.
VS Code's deprecated Local harness reads only `.vscode/mcp.json`, which this repo doesn't ship.
Leave Firebase off `~/.copilot/mcp-config.json` so it does not spawn in every repo.

Optional Play Console / Gradle servers stay in `.mcp.example.json` and are merged into a local `.mcp.json` working copy. See [google-play-mcp-setup.md](../google-play-mcp-setup.md) and [firebase-cli-and-mcp.md](../firebase-cli-and-mcp.md).

## Codex

`.codex/config.toml` declares MCP servers for this repo. Codex merges them once the project is trusted.

Codex discovers the same four operational workflows from `.agents/skills/`. This repository does not require an Expo plugin or Expo MCP; native build, simulator, and release procedures use the checked-in scripts and documentation. Keep general-purpose plugins and skills at user scope so this repository does not enlarge every session's initial skill catalog.

No marketplace or plugin is registered by this repository.
