# Counselors v0.8.0 plan

All three changes are implemented for v0.8.0. See the [CLI examples](../README.md#automatic-model-catalogs) to try them. The [fork review](fork-review-2026-12-12.md) explains which implementations informed the plan.

## 1. Refresh model catalogs during setup

Make new models selectable without waiting for a Counselors release. Read the provider's own metadata when a user lists models or opens a model picker. Keep saved profiles, groups and non-interactive setup defaults stable.

- Cover the seven built-in adapters and both local runtimes. Show the source, the last successful check and any fallback. Keep plain JSON output compatible.
- Cache for six hours, check local installations on each lookup and offer explicit refresh and offline modes. Keep the last good snapshot when a probe fails.
- Test with controlled provider responses and installed clients. Confirm that ordinary reviews do no extra discovery, profiles remain intact, and an unauthenticated or absent CLI does not break other catalogs.
- Before release, check a signed-in Amp installation against the JSON parser. Recheck the Gemini npm bundle and Claude Code cache formats on supported versions. These are best-effort sources.

## 2. Review committed changes against a base branch

In v0.7.0, `--context .` gathers staged and unstaged changes. A clean checkout after a push can leave a reviewer with an empty diff. Use explicit `--diff branch --base origin/main` to review what HEAD introduced since the merge base. Preserve today's default scope. A feature branch's tracking ref often points at the very commit being reviewed.

- Share the same context builder across run and loop. Show the selected base and resolved commit IDs in the report. Never fetch, switch branches or widen tool permissions implicitly.
- Resolve the base to a commit with argument-safe Git calls. Reject invalid revisions. Disable external diff drivers and text conversion. Apply the existing context budget and report truncation.
- Test a clean pushed branch, dirty index, detached HEAD, missing base, empty comparison and a large diff. Keep working-tree changes separate from a branch-only review.

## 3. Make a final comparison optional

The existing Markdown summary remains local. With `--synthesize <profile>`, the selected reviewer writes a separate comparison of agreement, disagreements and evidence from the last round’s successful responses.

- Show which profile will receive the reports. Never send local results to a hosted model implicitly. Treat report text as untrusted input and pass bounded text only.
- Apply the requested read-only policy, timeout and cost controls. Keep original responses and summary available if synthesis fails. Record the extra call separately.
- Test missing, failed, conflicting, oversized and instruction-like responses. Skip the extra request if fewer than two responses fit the budget.

## Release diagnostics

- `tools models --changes` compares IDs across successful snapshots of the same source.
- `doctor --group <name>` checks configured models without altering those snapshots.
- Final comparison reports show how many responses fit and which ones were shortened, with the exact remaining byte budget.

## Later candidates

Evaluate GitHub Copilot CLI first, then a text-only OpenAI-compatible endpoint with an OpenRouter profile, then Kiro CLI. Each needs explicit permission tests, a narrow credential policy and a tested model-listing path. Keep provider additions separate from changes to review scope.
