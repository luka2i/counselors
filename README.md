# Counselors

[![CI](https://github.com/luka2i/counselors/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/luka2i/counselors/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/luka2i/counselors)](https://github.com/luka2i/counselors/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Send one question to several AI coding tools in parallel.** Counselors runs the CLIs you already use, saves each answer as Markdown, and records the status of every tool in JSON. Compare the answers yourself or let the tools refine their reviews over several rounds.

[Install](#install) · [Quick start](#quick-start) · [Providers](#providers) · [Local models](#local-models) · [Minimal mode](#minimal-mode) · [Multi-round reviews](#multi-round-reviews) · [Blind voting](#blind-voting) · [Troubleshooting](#troubleshooting)

## Why this fork?

[luka2i](https://github.com/luka2i) maintains this fork of [Aaron Francis’s Counselors](https://github.com/aarondfrancis/counselors) independently. [Version 0.6.0](https://github.com/luka2i/counselors/releases/tag/v0.6.0) adds native support for the CLI now called Grok Build, integrates the [Antigravity adapter by Till Pieper and Kiruna Labs](https://github.com/aarondfrancis/counselors/pull/44), and lets you mix Ollama and LM Studio models with hosted agents.

This fork publishes its own [releases](https://github.com/luka2i/counselors/releases) and [changelog](CHANGELOG.md). The executable is still `counselors`.

[Version 0.6.1](https://github.com/luka2i/counselors/releases/tag/v0.6.1) makes cleanup safer, applies strict read-only checks during loop preparation, and stops leftover processes on macOS and Linux.

[Version 0.7.0](https://github.com/luka2i/counselors/releases/tag/v0.7.0) adds [Grok Build discovery and OpenCode support](#grok-build-and-opencode), plus [optional retries and pauses between rounds](#retries-and-round-delays). Existing Grok profiles keep their IDs. Retries and round delays are off by default.

[Version 0.8.0](https://github.com/luka2i/counselors/releases/tag/v0.8.0) adds [automatic model catalogs](#automatic-model-catalogs), [branch reviews](#review-committed-changes) and [optional comparisons](#opt-in-to-a-final-comparison). The 0.9.0 preview adds [blind voting](#blind-voting). To test a checkout before its release, use `npm ci` and `npm run build` in the checkout, then substitute `node dist/cli.js` for `counselors` in the examples.

## Install

Choose one method. The examples use Bash. Install and sign in to at least one [provider CLI](#providers) separately, or start with [local models](#local-models).

### With npm

Use Node.js 20 or newer. This installs `@luka2i/counselors` from the latest GitHub release.

```bash
npm install -g https://github.com/luka2i/counselors/releases/latest/download/counselors.tgz
counselors --version
```

### Standalone on macOS or Linux

The installer supports arm64 and x64. It checks the binary against its release SHA-256 checksum. Download the [pinned installer](https://github.com/luka2i/counselors/blob/v0.7.0/install.sh) in a scratch directory and review it before running it.

```bash
curl -fsSL https://raw.githubusercontent.com/luka2i/counselors/v0.7.0/install.sh -o install-counselors.sh
```

The default destination is `~/.local/bin`. Set `INSTALL_DIR` to change it. The installer selects the latest published release by default. Set `COUNSELORS_VERSION` to pin a published tag. Put that directory first on your `PATH` if you have another copy installed.

```bash
bash install-counselors.sh
export PATH="${INSTALL_DIR:-$HOME/.local/bin}:$PATH"
counselors --version
```

## Quick start

Run these commands in an empty directory. Automatic setup adds recommended profiles for detected CLIs and keeps existing profile IDs. The profiles are saved in your user configuration.

```bash
counselors init --auto
counselors ls
counselors doctor
```

Write a small, self-contained question to a new file.

```bash
cat > review.md <<'EOF'
In JavaScript, a cart stores its prices as [2, 10, 3].
What does prices.sort() return? Give one fix for numeric order.
Use at most two sentences. No tools or file changes are needed.
EOF
```

If `counselors ls` showed no profiles, configure a [provider](#providers) or [local model](#local-models) first. Preview the commands without sending the prompt.

```bash
counselors run -f review.md --dry-run
```

To send a real request to one tool, use an ID from `counselors ls`. This example requires the recommended Codex profile. Each invocation uses the chosen provider’s credentials, quota, and billing rules.

```bash
counselors run -t codex-gpt-6.2-sol -f review.md
```

Look in `./agents/counselors/` for the new run directory. Open `summary.md` for the status and `codex-gpt-6.2-sol.md` for the answer.

## Providers

An **adapter** knows how to launch a CLI. A **profile** is a saved combination of executable, model, and flags. Pass profile IDs to `--tools` and adapter names to `tools models`.

| Provider | Executable | Profile from `init --auto` | How model selection works |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs/en/overview) | `claude` | `claude-default` | CLI default, aliases, or named models |
| [OpenAI Codex](https://github.com/openai/codex) | `codex` | `codex-gpt-6.2-sol` | Explicit model ID |
| [Grok Build](https://docs.grok.com/build/whats-new) | `grok` or a verified alias | `grok-default` | CLI default or a model from the installed CLI |
| [Antigravity](https://antigravity.google/docs/cli/install) | `agy` | `antigravity-default` | CLI default or a model from the installed CLI |
| [Gemini CLI](https://github.com/google-gemini/gemini-cli) | `gemini` | Choose manually | Model IDs for eligible accounts |
| [Amp](https://ampcode.com/) | `amp` | `amp-default` | Configured default, model ID, or legacy mode |
| [OpenCode 1.x](https://opencode.ai/docs/cli/) | `opencode` | `opencode-default` | CLI default or a full `provider/model` ID |
| [Ollama](https://ollama.com/) and [LM Studio](https://lmstudio.ai/docs/cli) | `ollama` or `lms` | Add manually | Exact local model ID |
| Custom CLI | Your executable | Add manually | Your flags and input format |

Inspect the catalogs before choosing a model. A listed model can still require a different account or plan.

```bash
counselors tools models
counselors tools models grok --json
counselors tools models antigravity --json
```

For interactive setup, use `counselors init` without `--auto`. The `counselors tools add` wizard lets you add a model or a custom executable later. A custom tool can receive the prompt over stdin or a request to read a file. Grok Build can use the CLI login or `XAI_API_KEY`.

### Automatic model catalogs

With Counselors 0.8.0 or later, inspect all providers or refresh a single catalog.

```bash
counselors tools models --details
counselors tools models --changes
counselors tools models grok --changes --json
counselors tools models codex --refresh --json --details
counselors tools models --offline --json
```

Listing models or opening the interactive `init` or `tools add` picker refreshes the requested provider when its snapshot is missing or six hours old. Ollama and LM Studio are checked every time. In a terminal, omit the model ID from `tools add-local` to choose an installed model. Scripts should supply the exact ID.

| Provider | Discovery source |
| --- | --- |
| Claude Code | Newest readable local Claude Code model catalog, plus stable aliases |
| Codex | Visible entries from `codex debug models`, then the local Codex model cache |
| Gemini CLI | Built-in presets supplemented with model constants from supported npm bundles |
| Grok Build | `grok models` or the same command on a verified unified alias |
| Antigravity | `agy models` |
| Amp | `amp models --json` with a signed-in CLI, plus existing mode presets |
| OpenCode | `opencode models --pure` |
| Ollama | `ollama list`, then local registry manifests when no custom host is set |
| LM Studio | `lms ls --llm --json` |

- `--changes` refreshes the catalog and compares model IDs with the previous successful snapshot for that provider. `+` marks IDs that appeared and `-` marks IDs that disappeared. A first check establishes a baseline. A failed check or a switch between different sources produces no additions or removals. An empty list from a working local runtime can mean the last local model was removed.
- `--changes --json` returns source metadata and a `changes` object with `status`, `previousCheckedAt`, `added`, `removed` and `saved`. Add `--details` to include the full model list. Run `--changes` instead of a separate refresh, since a successful refresh updates the comparison baseline. It cannot be combined with `--offline`.
- `--refresh` checks the source immediately. Provider CLIs may contact their services. Counselors sends no inference prompt.
- `--offline` only reads saved Counselors snapshots and built-in defaults. It never launches a provider. Use it separately from `--refresh`.
- Plain `--json` keeps the provider-to-array format. Add `--details` for `models`, `source`, `status` and `checkedAt`. The timestamp records when Counselors successfully read that source. A vendor cache or installed bundle may itself be older.
- A failed check keeps the last successful list as `stale`. With no snapshot, the provider shows built-in presets (`fallback`) or `unavailable`. An empty list from a working local runtime means it reported no eligible local chat models.

Snapshots live in `model-cache/` beside `config.json`. Refreshing never rewrites saved profiles or groups. Use `--refresh` after changing accounts or provider settings. The catalog does not verify quotas or model access. Custom executables have no common discovery protocol and are never probed by this command. `init --auto` keeps its recommended defaults. `run` and `loop` do no catalog discovery.

### Grok Build and OpenCode

[Cursor and Grok now share Grok Build](https://grok.com/news/cursor-is-now-grok-build). Keep using the `grok` adapter, existing profile IDs and groups. The unified CLI can also list Composer and third-party models. A model in the catalog may require credits beyond the weekly allowance. Check your plan before sending a real request.

Counselors looks for `grok` first. If missing, it checks `agent` and then `cursor-agent`. Only aliases whose version identifies Grok Build and includes `[unified]` qualify for automatic setup. Check executable paths before use. Version detection identifies the protocol and does not authenticate the publisher.

List the models for each installed CLI. Use the setup wizards to save the profiles you want.

```bash
counselors tools models grok --json
counselors tools add grok
counselors tools models opencode --json
counselors tools add opencode
```

- **Existing Cursor profiles.** Custom tools keep their configured command. Early v0.7.0 preview profiles with `"adapter": "cursor"` can still use the dated legacy `cursor-agent` CLI in sandboxed Ask mode by default. A saved alias that switches to the unified CLI uses the Grok Build protocol. No second provider is added for Cursor.
- **OpenCode** uses `opencode run --pure` with the prompt on stdin. Use a 1.x CLI that supports `--pure` (tested with 1.19.6). OpenCode 2.5.1 rejects this flag. The adapter requests read access and denies edits, shell commands and access outside the project by default.
- Both providers keep the CLI default available. Strict reviews skip both providers.

## Compare four answers

Use the four IDs below only if they appear in `counselors ls`. You can substitute your own IDs or shorten the list. The first command creates or updates the user-wide group named `review`.

```bash
counselors groups add review --tools claude-default,codex-gpt-6.2-sol,grok-default,antigravity-default
counselors groups list
counselors doctor --group review
counselors run --group review -f review.md --dry-run
counselors run --group review -f review.md --json
```

`counselors doctor --group review` checks only the selected group, its binaries, versions, read-only capabilities and configured models. It reads catalog metadata without advancing the `--changes` baseline or sending an inference prompt. Provider CLIs can contact their services. Missing models produce warnings because a catalog can be incomplete. Unknown or empty groups, missing profiles, missing executables and known cloud models in local profiles fail the check. CLI defaults, aliases and custom profiles cannot establish model access or remaining quota. Use `tools test` to send a real prompt.

In a v0.6.0 run of the [quick start](#quick-start) question, all four tools returned `[10, 2, 3]` and suggested `prices.sort((a, b) => a - b)`. Only Claude pointed out that `sort()` also mutates the array. If callers need the original order, sort a copy with `[...prices].sort((a, b) => a - b)`.

That last detail is worth testing even though only one reviewer mentioned it. See [five more review examples](docs/review-examples.md) for cases where reviewers disagreed.

## Local models

Native chat sends text to the local CLI. Put the relevant code in the prompt because these profiles cannot open repository files on their own. For a local-only run, explicitly select local profile IDs.

Ollama can list [cloud models](https://docs.ollama.com/cloud/models) alongside downloaded models. Counselors filters known cloud tags and remote aliases during setup. A custom `OLLAMA_HOST` must be a loopback address and is saved with new Ollama profiles. Existing profiles are unchanged. If an explicit ID cannot be checked or an alias later changes, the server decides where inference runs. For sensitive data, [disable cloud features on the server](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) with `OLLAMA_NO_CLOUD=1`.

Start the service for your chosen runtime. Check which models are already installed with the corresponding command.

```bash
ollama list
lms ls --llm
```

These examples use two downloaded models and the [sample prompt](#quick-start). Replace the model IDs with yours. Choose unused profile names. If you only have one runtime, add just that profile and pass its name alone to `--tools`.

```bash
counselors tools add-local ollama qwen2.5:0.5b --name ollama-demo
counselors tools add-local lmstudio qwen/qwen3.6-27b --name studio-demo
counselors run --tools ollama-demo,studio-demo -f review.md --json
```

The default driver uses each runtime’s native chat command. For repository access, add a separate profile with `--driver codex`. That option requires Codex, a running local provider, and a model compatible with Codex tool calls. Counselors disables Codex web search for that profile.

## Prompts and context

| Input | What happens |
| --- | --- |
| Inline question or piped text with `run` | Counselors wraps the question in a second-opinion request unless you use `--minimal` or `--minimal-strict`. |
| `run -f` | Skips the review template. Useful for translations and tasks with a specific response format. Individual CLIs can still add instructions. |
| `--context` | Collects the named files first, then adds staged and unstaged Git changes if space remains. Use `.` for the diff alone. |
| `mkdir` | Prepares an output directory without calling a model. With a prompt it also prepares a prompt file. |

Preview a request that includes a file. Inspect the generated `prompt.md` for sensitive content before sharing it.

```bash
counselors mkdir "Which comparison is wrong?" --context review.md --json
```

Since v0.6.1, `-f` with `--context` writes the combined prompt into a fresh run directory. File and stdin tools receive the same context. With v0.6.0, put the context in the file yourself and use `-f` alone. In the v0.9.0 preview, `-f` reuses only a fresh output directory containing `prompt.md` and optionally the run marker. A different filename or existing reports trigger a fresh directory. Earlier versions could overwrite reports in this case.

### Review committed changes

On a feature branch, select a local base ref such as `origin/main`. Preview the prompt without contacting a model. The second example shows the planned invocation for a configured profile.

```bash
counselors mkdir "Review the committed changes" --diff branch --base origin/main --json
counselors run "Review the committed changes" -t codex-gpt-6.2-sol --diff branch --base origin/main --dry-run
```

- `run`, `loop` and `mkdir` compare the merge base with the current HEAD. The patch excludes pending edits and changes unique to the base. Counselors uses local refs without fetching or switching branches. An empty comparison or unresolved base stops the command before dispatch.
- The prompt and reports show the base, resolved commits and any truncation. JSON includes `branchDiff`. Explicit `--context` files come from disk and take priority within `maxContextKb` (50 KiB by default, capped at 10 MiB). If they leave no room for a branch diff, the command stops before dispatch. A partial branch diff triggers a warning and includes a file summary when it fits. The diff sets what Counselors includes in the prompt. An agent with repository access can still inspect the working directory.
- `--diff working` is equivalent to `--context .`. A clean working tree never triggers an implicit branch review. Drop `--dry-run` to dispatch.

## Minimal mode

**0.9.0 preview.** Use `--minimal` for a self-contained question or translation. Counselors starts each attempt in a fresh temporary directory, skips its usual inline review template and asks the CLI to suppress skills and plugins. It warns on stderr about profiles with partial support. **`--minimal-strict` stops the whole plan before dispatch** if any required profile has partial support, including a judge or final writer.

Build this checkout with `npm ci` and `npm run build`. These examples use the [review group](#compare-four-answers) and make no model calls.

```bash
node dist/cli.js doctor --group review --minimal
node dist/cli.js run -g review --minimal --dry-run "Translate 'Good morning' into Ukrainian."
node dist/cli.js run -t claude-default,codex-gpt-6.2-sol --minimal-strict --dry-run "Explain the idiom break the ice."
node dist/cli.js loop -g review --minimal --rounds 2 --dry-run "Suggest a book title."
node dist/cli.js council -g review --minimal --chair host "Suggest a book title."
```

Use `doctor --minimal` to check installed CLIs, optionally scoped to a group. Both minimal modes also check the required CLI options against `--help` and check Codex feature switches with `features list` before starting a run, even for a dry run. A failed check or missing option stops the entire plan before any model receives a prompt. Partial support produces a warning with `--minimal` and stops `--minimal-strict`. The run uses the executable path that passed these checks, including retries and final reviewers. This leaves your saved profile unchanged.

Remove `--dry-run` to launch `run` or `loop`. For `council`, check the printed plan before adding `--max-calls`. The flags apply to answers, retries, votes and final reviews. When using `--from`, only new calls are affected. Check `minimal.partial` in `run.json` or `plan.minimal.partial` in `council.json`.

| CLI | Minimal mode behavior | Accepted by `--minimal-strict` |
| --- | --- | --- |
| Claude Code | Requests safe mode, disables slash commands, tools and session persistence, and restricts MCP. | Yes |
| Codex | Ignores user config, disables plugins, bundled skills and host skill discovery, and uses an ephemeral session. Two skill controls are experimental. Check your model and provider if you normally set them in `config.toml`. | Yes |
| Native Ollama and LM Studio | Uses the standard text-only profiles created by `tools add-local`. | Yes |
| Grok Build | Requests verbatim input, turns off memory and Claude/Cursor discovery. Grok’s own skills and plugins can still load. | No |
| Antigravity | Disables slash and skill expansion and requests read access to the temporary prompt. Global customization can still load. | No |
| Gemini CLI, Amp and OpenCode | Restricts extensions, tools or external skills where supported. Workspace trust and global settings can affect discovery. Amp usage probes are skipped. | No |

Bring the necessary text with `-f`, stdin or explicit context. `--context` and `--diff` still send the selected code and changes. Loops with `--minimal` pass bounded excerpts of previous responses inline and reject `--preset` and `--discovery-tool`. Both modes require read-only dispatch and reject custom commands, legacy Cursor and incompatible profile flags such as plugin paths and session resumes.

Codex must report host skill discovery skipped, skill descriptions omitted, and plugins, apps, shell access through `shell_tool` and automatic skill MCP installation disabled. The `unified_exec` backend may remain enabled when `shell_tool` is disabled.

These checks verify advertised options and selected feature settings. They cannot inspect the provider’s final prompt, guarantee plugin isolation or enforce a token limit. Built-in features, managed policy and provider instructions can still apply. Use current CLIs and trusted wrappers. Counselors never falls back to a regular launch. Normal output files are saved even after the temporary directories are removed.

## Multi-round reviews

Try two real rounds with the Ollama profile above. File-based agents receive references to up to eight previous reports. Native chat profiles receive bounded excerpts of up to eight successful responses.

```bash
counselors loop -t ollama-demo -f review.md --rounds 2 --json
```

For a repository review, list the presets and preview a bug hunt. The quoted argument is the focus of the review. Remove `--dry-run` when you are ready to run the preparation steps and review rounds.

```bash
counselors loop --list-presets
counselors loop --preset bughunt "Check sorting and missing tests" --rounds 3 --tools codex-gpt-6.2-sol --dry-run
```

- **Presets.** `bughunt`, `contracts`, `invariants`, `regression`, and `security` default to three rounds. `hotspots` defaults to four. All six request strict read-only dispatch by default. You can also pass a YAML file path to `--preset`. Start with the [bughunt definition](assets/presets/bughunt.yml). The fields `name` and `description` are required, while `defaultRounds` and `defaultReadOnly` are optional.
- **Preparation.** Since v0.6.1, presets and ordinary inline questions use the first eligible tool for discovery and prompt writing. Use `--discovery-tool` to choose another profile. Without a preset, `-f`, piped input, or `--no-inline-enhancement` skips those steps. Ordinary loops add review guidelines. [Minimal mode](#minimal-mode) skips both preparation steps and those guidelines.
- **Stopping.** `--duration` is checked between rounds. The first round always starts, and an active round can exceed the duration. Set `--rounds` as well if you want a count limit. By default, the loop stops early when total words fall below 30% of the previous round. Set `--convergence-threshold 0` to disable this check.
- **0.9.0 preview.** Empty discovery or prompt-writing output stops preparation before reviewers start. Convergence requires two complete rounds with the same profiles and nonempty replies. A missing, failed or empty reply ends the loop with `outcome: "incomplete"` in `run.json` and skips the final comparison. Inspect `outcome` and each report even when the command exits successfully.

### Retries and round delays

Retries are off by default. Each additional attempt can consume quota. Preview a run using a configured profile and the file from the quick start.

```bash
counselors run -t codex-gpt-6.2-sol -f review.md --retries 2 --retry-delay 2s --dry-run
counselors loop -t codex-gpt-6.2-sol -f review.md --rounds 3 --round-delay 30s --dry-run
```

- `run` and `loop` accept up to three retries per invocation, including loop preparation. Only the failed tool retries. A nonzero exit with empty stdout and a transient error such as HTTP 429 or 503 on stderr can trigger a retry. Timeouts, partial answers and recognized login, billing and quota errors stop retries.
- Delays start at two seconds and double up to 60 seconds. Use `--retry-delay` with a positive retry count to change the first delay. A `Retry-After` header on its own line can extend the wait. If it requires more than 60 seconds or the wait would use up the remaining timeout, Counselors stops retrying. With retries enabled, the tool report includes `attempts` counting the initial request.
- `--round-delay` adds a pause before each subsequent round, up to 24 hours. It defaults to zero. The pause counts toward `--duration`. Press Ctrl+C to cancel a wait.

### Can reviewers see who wrote each answer?

The first round sends each reviewer the prompt without other reviewers’ answers. This does not isolate tools with access to shared files. In later `loop` rounds, filenames or inline labels identify the profiles behind earlier answers. The optional final reviewer also receives each excerpt with its profile ID. These labels are user-configured names and may differ from the underlying model IDs. `run` and `loop` ask for a comparison of the evidence. Only [`council`](#blind-voting) collects and counts votes.

### Opt in to a final comparison

Use `--synthesize <profile>` with `run` or `loop` to ask one saved profile to compare successful answers. The reviewer can be one of the original profiles. Preview the destination first. Replace the profile IDs with your own.

```bash
counselors run -t claude-default,codex-gpt-6.2-sol -f review.md --synthesize codex-gpt-6.2-sol --dry-run
counselors loop -t ollama-demo,studio-demo -f review.md --rounds 2 --synthesize studio-demo --dry-run
```

**Check the recipient before removing `--dry-run`.** Choosing a hosted reviewer sends it excerpts that can include local answers and private code. For a local workflow, select local profiles for the original reviews and the comparison. The extra invocation can consume quota. With no `--synthesize` flag, only the existing local summaries are generated.

- Counselors compares nonempty, successful answers from the last round only. It skips the extra call if fewer than two responses fit, the loop stops due to cancellation, or the time budget expires.
- The prompt contains instructions and labelled excerpts captured in memory. The comparison uses a fresh temporary working directory. Counselors never expands file references from report text. The reviewer gets at least `bestEffort` read-only restrictions even when the original run uses `--read-only off`. The CLI and its configuration determine which tools are available. Use a trusted profile. A temporary directory alone cannot prevent file or network access.
- The serialized prompt shares `maxContextKb` across reviewers with a maximum of 1 MiB. The profile timeout, read-only policy and retry settings apply. A timed loop may stop before another round to leave time for the comparison. It estimates the time needed from the last round and still skips comparison if the deadline has passed.
- The terminal and Markdown summary show how many nonempty successful answers fit, which profiles were truncated or omitted, and how many bytes remain. In `run.json`, `synthesis.context` records `profiles`, `successfulResponses`, `omitted`, `budgetBytes`, `usedBytes` and `remainingBytes`. These byte counts cover the serialized comparison prompt, including instructions and JSON escaping. They do not measure provider tokens or quota. Skipped comparisons use zero bytes.
- Check `synthesis.status` in `run.json` separately from `tools`. The `sources` and `truncated` arrays identify the excerpts used. The nested `report` records the extra invocation, output path and any available cost. A failed comparison leaves the original answers and local summary available.

## Blind voting

**0.9.0 preview.** Build this checkout first. Use `run` for a repository investigation and `council` for a self-contained question or a vote on saved answers. Plain `council` prints a plan and exits without calling models. Choose the [four-member review group](#compare-four-answers) or replace the group and profile names below with your own.

| Four authors | New answers | Reuse answers with `--from` |
| --- | ---: | ---: |
| One blind judge scores and writes the final answer in one response (`--judge`) | 5 calls | 1 call |
| Each author reviews the other three, then Counselors counts votes locally | 8 calls | 4 calls |
| Peer voting with an additional final writer (`--synthesize`) | 9 calls | 5 calls |
| Three voters, one answer-only author, `--chair host` | 7 calls | 3 calls |
| Three voters, one answer-only author, `--chair <profile>` | 7–8 calls | 3–4 calls |

```bash
node dist/cli.js council --group review -f review.md
node dist/cli.js council --group review -f review.md --judge studio-demo
node dist/cli.js council --group review -f review.md --synthesize codex-gpt-6.2-sol
```

In the 0.9.0 preview, `council` and commands with `--synthesize` check the selected executables before the first model request. Grok aliases such as `agent` must identify as a compatible CLI at this point and again at launch. Reusing a run skips executable checks for authors who make no new calls. A relative path like `./reviewer` must exist in the invocation directory. Only bare executable names use command search.

**Review the recipients before approving.** Each judge gets the question and excerpts of the answers it scores. Hosted recipients can receive local answers and private code. Adding `--max-calls 9` to the third example authorizes up to nine prompt-bearing CLI launches. An insufficient budget stops the plan before sending any prompts. `--dry-run` always wins. `launchedCalls` counts processes that start, including ones that later fail. Local version, help and feature checks are excluded. Council skips separate Amp usage queries. Provider-side tools, reasoning, internal retries and token usage vary by CLI.

To avoid repeating a completed review, give `--from` the directory containing `run.json`, `prompt.md` and the successful `<profile>.md` files. Select the same authors explicitly. New single-round runs record `promptSha256` and each successful report’s `outputSha256` in `run.json`. A changed question or answer, even a trailing newline, stops reuse before voting. Restore the original files or start a new run. Ambiguous legacy file prompts are rejected. You can preview a legacy run without checksums. To reuse it, first verify the question and every answer yourself, then add `--allow-unverified` alongside `--from` and `--max-calls`. This flag cannot override a checksum mismatch, an ambiguous prompt or a filename collision. These hashes detect accidental changes only, so use trusted run directories.

For example, set `RUN_DIR` to a single-round output directory and use a verified [local profile](#local-models) for a single combined review. This preview makes zero calls. Append `--max-calls 1` to launch it.

```bash
node dist/cli.js council --group review --from "$RUN_DIR" --judge studio-demo --json
```

### Who votes and who chairs?

All authors vote by default. Use `--answer-only` to exclude specific authors from voting. At least two voters must remain. These commands preview a four-author council with three voters.

```bash
node dist/cli.js council --group review --answer-only grok-default --chair host -f review.md
node dist/cli.js council --group review --answer-only grok-default --chair claude-default -f review.md
```

- `--chair <profile>` calls a member or an outside profile only if the vote needs a decision. The chair receives freshly shuffled excerpts, aggregate scores and anonymous reviewer comments within the prompt budget. Allow for the full plan with `--max-calls 8` in the second example. Check `launchedCalls` in `council.json` for the actual count.
- `--chair host` writes the same blind prompt to `chair.md` if a decision is needed. Give only that file to the calling agent for synthesis. The CLI makes no extra model request and reports `awaiting-host` with exit code 0. The host may use tokens when it answers.
- `--chair none` stops at the ranking. `--synthesize <profile>` always requests a final writer after a valid vote, with excerpts and aggregate scores only. `--judge <profile>` replaces peer voting with a single combined review.

To save defaults, create a separate group. Replace the sample IDs with configured profiles. The first command writes your user configuration. Repeating `groups add` replaces the membership and roles together.

```bash
node dist/cli.js groups add panel --tools claude-default,codex-gpt-6.2-sol,grok-default,antigravity-default --answer-only grok-default --chair host
node dist/cli.js groups list
node dist/cli.js council --group panel -f review.md
```

Saved roles apply only to `council` with that single group. Explicit flags override the corresponding defaults. `--judge` ignores both saved roles. Use `--tools` alone for an independent panel. Project settings cannot appoint a recipient.

### How voting works

- Choose 3–12 distinct profiles for peer voting. Each voter sees letters instead of profile IDs and never sees its own answer. Each answer occupies every position exactly once if everyone votes. With fewer voters, no position repeats for an answer. `--judge` accepts 2–12 authors and shuffles once. Use a separate judge to avoid scoring its own answer.
- Each voter returns four integer scores from 0 to 10 and a short reason per answer. The default weights are `--weights 40,25,20,15` for correctness, completeness, reasoning and usefulness. Counselors ranks by weighted mean out of 100, then the fraction of eligible reviews that awarded first place. Tied favorites split a vote. Exact ties share a rank.
- With a chair, a unique winner can bypass the final review when every voter who saw it placed it first without a tie. This requires at least two such voters, a complete ballot set and no clipped questions or answers. Counselors copies the winning answer into `synthesis.md`, preserving indentation and line endings, and records `consensus` in `council.json`.
- The final writer receives ranks and scores without review counts. When some authors do not vote, the scores in the prompt are rounded to whole points. The chair receives an equal number of randomly sampled comments per answer before the byte limit is applied. Individual comment scores stay private in these mixed panels. All votes still count toward the ranking.
- `summary.md` lists the results and evidence. `council.json` and `--json` reveal ballot mappings to the operator. Keep them private. Writing style, signatures and the question itself can still identify an author.
- A missing answer or invalid ballot stops the vote without retries or a winner. If a ballot fails, queued ballots are skipped and requests already in progress can finish. An interrupted author’s partial output remains available for inspection and is ineligible for `--from`. Counselors saves `launchedCalls` at each process start so interrupted runs retain their count. If the final writer fails, the ranking survives. Check the exit code and `status` before consuming a final answer.

### What reaches the provider?

Counselors launches a separate CLI process for each request. It does not forward your host chat or copy your skills directory into the question. A provider CLI can load its own system instructions, project rules, skill descriptions, plugins, MCP tools and memory. Read-only settings govern actions and do not guarantee a small context.

`council` skips the normal inline review template. Each invocation gets a fresh temporary working directory and the adapter's restricted comparison settings. Include the relevant facts or code in your question. Global settings and custom wrappers can still affect the request. For a repository review, run `run` first and use `--from` to vote on the results.

Each serialized ballot or final writer prompt fits within the smaller of `maxContextKb` and 8 KiB. The minimum setting is 2 KiB. Short answers leave more room for longer answers and the question. The chair uses any space left after that for additional reviewer comments, including in `--chair host` handoffs. Each voter sees the same excerpt for a given author and the same question excerpt. The question and each answer may still be clipped for review. Check `context` in `council.json`. The original author prompts are sent in full. These byte limits cannot enforce a token budget.

## Results and automation

By default, each run gets a timestamped directory under `./agents/counselors/`. Use `--output-dir` to choose a dedicated base directory. In the 0.9.0 preview, only one invocation can claim a fresh `prompt.md` directory. Concurrent or later invocations get separate directories. When `loop -f` adds context or instructions, it keeps the original file and writes the expanded prompt in a separate directory. Use the paths in the returned manifest.

| File | What to check |
| --- | --- |
| `run.json` | Tool IDs, statuses, durations, word counts, and paths. Loops also include `rounds` and `totalRounds`. |
| `<profile>.md` and `<profile>.stderr` | The CLI’s stdout and diagnostics. Some CLIs include loading progress in stdout. |
| `synthesis/<profile>.md` | Optional comparison. Check `synthesis.status` before using it. |
| `summary.md` | Single-run status and extracted headings. Counselors builds this locally without another model call. |
| `round-N/` and `final-notes.md` | Each round has a prompt, tool reports, and `round-notes.md`. The final notes cover all rounds. |

For scripts, request `--json` and check that **every expected ID** appears in `tools` with `status` equal to `success` and a nonempty response. Check each round separately in loops. A zero exit code can accompany failed reports, and strict filtering can omit profiles entirely.

In the 0.9.0 preview, each output stream has a 10 MiB byte limit. A clipped answer has `status: "error"` and `outputTruncated: true`. Its partial file remains available for inspection. Counselors excludes it from comparisons and voting. A clipped diagnostic stream sets `stderrTruncated: true` independently. Complete answers up to 10 MiB can be reused with `--from`.

## Configuration

`counselors config` prints the global configuration from `$XDG_CONFIG_HOME/counselors/config.json`, normally `~/.config/counselors/config.json`. Defaults are a 900-second tool timeout, four parallel jobs, a 50 KiB context budget, and best-effort read-only mode. A profile can have its own timeout.

To limit parallelism for one project, save this as `.counselors.json` in the directory where you run Counselors.

```json
{
  "defaults": {
    "maxParallel": 2,
    "maxContextKb": 32
  }
}
```

Project files can override defaults, including the output directory. They cannot define tools or groups or weaken the global read-only setting.

- In the 0.9.0 preview, avoid `prompt`, `summary`, `round-notes` and `final-notes` as profile names. Profile filenames must be distinct after sanitization, ignoring case. Use `tools rename` to repair existing names.
- Set `"optIn": true` on a global profile to exclude it from implicit selection in `run`, `loop`, and `tools test`. You can still select it explicitly or through a group.
- In the 0.9.0 preview, `run` and `loop` take the highest number of occurrences of each profile in any one selected group. A profile listed once in one group and twice in another runs twice, in either group order. A group also absorbs the first matching ID in `--tools`. Further explicit repetitions request independent answers. Peer councils require distinct members.
- Without `--tools` or `--group`, an interactive terminal offers a picker when multiple profiles qualify. Select IDs explicitly in scripts. Empty selectors stop the command.

### Command reference

Use the built-in help for the full list of flags and subcommands.

```bash
counselors --help
counselors run --help
counselors loop --help
counselors tools --help
counselors groups --help
```

| Task | Subcommands after `counselors` |
| --- | --- |
| Find installed CLIs and inspect settings | `tools discover`, `ls -v`, `config`, `doctor`, `doctor --group review` |
| Choose models and manage profiles | `tools models`, `tools add`, `tools add-local`, `tools rename`, `tools remove` |
| Reduce skill and plugin context | `run`, `loop` or `council` with `--minimal` or `--minimal-strict` (0.9.0 preview) |
| Send a short test prompt | `tools test` followed by space-separated profile IDs |
| Manage groups | `groups add`, `groups list`, `groups remove` |

### Coding agent setup

These commands print the setup guide and skill template. Adapt the template to your agent and preserve local edits when updating it.

```bash
counselors agent
counselors skill
```

## Security and read-only behavior

Run trusted executables in a trusted directory. A read-only agent can still read sensitive files or send data to a provider. Use an isolated checkout and remove secrets before reviewing unfamiliar code.

| `--read-only` | Config value | Behavior during dispatch |
| --- | --- | --- |
| `best-effort` (default) | `bestEffort` | Request available restrictions and include tools with weaker guarantees. |
| `strict` | `enforced` | Skip tools whose adapters report less than enforced protection. |
| `off` | `none` | Omit optional read-only restrictions. The CLI’s own policies still apply. |

**What strict mode covers**

- Claude, Codex, and Gemini report enforced protection. Grok Build, OpenCode and Amp deep mode report best effort. Antigravity uses session settings and can downgrade when it finds broader or unreadable permission settings.
- Since v0.6.1, strict Amp profiles require a readable, regular settings file with a nonempty subset of the [bundled read-only tools](assets/amp-readonly-settings.json) and no other settings. Check `doctor` warnings. Custom profiles rely on the level you declare. Native local chat is marked enforced because it receives text.
- Since v0.6.1, strict mode filters dry runs and checks both loop preparation phases. An ineligible `--discovery-tool` stops the run. A preset cannot weaken your configured policy. You can still override it with `--read-only`.
- In v0.6.0, check the Amp settings file yourself. Dry runs show unfiltered tools and loop preparation skips eligibility checks. Use a trusted discovery profile or skip preparation with a non-preset file loop.
- In the 0.9.0 preview, `council` always applies at least best-effort restrictions and respects a stricter configured policy. It stops if a required profile is ineligible. `doctor --group <name>` checks saved roles and includes an outside chair. The council checks the outside chair executable before sending prompts.
- Through v0.8.0, child processes can inherit keys for several providers. Unset unrelated credentials. Exclude run directories from version control and redact reports before sharing them.

**Account settings in the 0.9.0 preview**

Counselors scopes provider keys to the selected adapter. Codex and Claude use `CODEX_HOME` and `CLAUDE_CONFIG_DIR` respectively across discovery, compatibility checks and execution. Native `tools add-local` profiles use `OLLAMA_MODELS` or `LMSTUDIO_HOME` consistently for model discovery, probes and execution. Version and help checks omit API keys. Amp usage checks follow the selected executable. OpenCode uses the configured model prefix for OpenAI, Anthropic or Google keys. In `extraFlags`, supply one model selector. Both `["--model", "openai/demo"]` and `["--model=openai/demo"]` work, as do the corresponding `-m` forms. Replace the example with an available model. For other providers, configure authentication in OpenCode.

Custom profiles receive no provider keys by default. To forward a specific variable to a trusted wrapper, add `"passEnv": ["OPENAI_API_KEY"]` to that profile in your global `config.json`. Use only names from the [account variable list](src/core/provider-env.ts). Keep the values in your environment. A CLI can still read files and saved logins accessible to your user. The `tools test` probe requires a successful exit and a response of exactly `OK` after trimming whitespace.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Profile missing | Compare `counselors ls` with `counselors tools models`. A model catalog lists choices. Only saved profiles can run. |
| Antigravity returns HTTP 429 | Check the signed-in account and quota with `agy usage`. Respect the retry or reset time. A catalog entry alone does not establish remaining capacity. |
| Grok Build reports a model is outside weekly usage | Choose a model included in your plan. Retrying cannot change the allowance. |
| No eligible tools | Check the effective permissions with `doctor`. A strict run containing only Grok Build will have no eligible tools. |
| Login or model error | Verify the provider CLI directly. `doctor --group review` also checks pinned IDs against the provider catalog. A real prompt tests access. |
| Empty or unexpected answer | Check the individual Markdown and stderr files. For short, exact tasks use a prompt file with `run`. |
| Local model fails | Check the runtime, available memory, and exact model ID. The `tools test` probe has a 30-second timeout, which may be too short for a cold start. |

### Updating and cleaning up

Inspect the installed version and preview an upgrade. To apply an update, repeat your chosen [installation method](#install) with the desired release or use the upgrade command without preview flags on a supported installation.

```bash
counselors upgrade --check
counselors upgrade --dry-run
```

In the 0.9.0 preview, Counselors locks the installation during the final version check and update. npm, pnpm and Yarn install the exact stable tag checked. The update stops if the installation changes during the release lookup. Package manager probes and installs omit the [provider account variables](src/core/provider-env.ts).

Standalone upgrades check the downloaded binary’s checksum and run its version check in a staging directory. The current command stays available until a single atomic replacement. To switch a newer standalone build to the latest stable release, explicitly use `upgrade --allow-downgrade`. The separate `--force` option only overrides the install location check.

If an interruption leaves a `.upgrade-lock` directory, first confirm no updater is running. Check that the installed command works and inspect the lock directory for a `previous` binary from an older updater. If the command is missing, restore that trusted copy or reinstall. Move the stale lock aside before retrying.

**Use a dedicated output directory.** Preview candidates before deleting anything. Cleanup uses the modification time of immediate subdirectories. The default age is one day.

- Since v0.6.1, cleanup recognizes a matching `.counselors-run` marker or a legacy run with a matching timestamped directory, `prompt.md`, and valid `run.json`. Incomplete legacy runs may need manual review. If a project changes the output directory, specify the intended path with `--output-dir` even with `--yes`.
- In v0.6.0, cleanup considers every old subdirectory. Check the project’s `outputDir` carefully.

```bash
counselors cleanup --dry-run --older-than 7d
```

## Contributing

[Report an issue](https://github.com/luka2i/counselors/issues) with the Counselors version, OS, provider CLI version, and a minimal example. Remove credentials and private prompts. Include tests for behavior changes.

From a checkout with Node.js 20+ and npm, build before running the integration tests.

```bash
npm ci
npm run build
npm run typecheck
npm run lint
npm test
```

The [release workflow](.github/workflows/release.yml) uses the [Bun build script](scripts/build-binaries.ts) for macOS and Linux. macOS builds use ad hoc signing by default. For distribution, set `COUNSELORS_CODESIGN_IDENTITY` to a Developer ID Application identity, submit a ZIP of the signed executables for Apple notarization, verify acceptance, and publish checksums for the final binaries.

## License

[MIT](LICENSE) © 2026 Aaron Francis and Counselors contributors.
