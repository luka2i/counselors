# Comparing review reports

These five cases are adapted from the [original Counselors README by Aaron Francis and contributors](https://github.com/aarondfrancis/counselors/blob/ddf0a2476d95939cb161c187d195283e358a9a65/README.md#examples). They describe past reviews of specific projects. Treat the model responses as hypotheses to test against your own code and dependency versions.

The [four-tool walkthrough](../README.md#compare-four-answers) shows how to collect reports. For each decision, separate what the reviewers observed from what they proposed. Write down the smallest check that would settle a disagreement.

## Tauri window close requests

> Does the Tauri 2.x close handler use the right API? Can a targeted event reach other windows? Should “Stop All” apply to one window or the whole app?

| Decision | Claude Opus | Gemini Pro | Codex |
| --- | --- | --- | --- |
| Cancel the close | Accepted `set_prevent_default(true)` | Accepted the plan | Suggested `api.prevent_close()` |
| Target an event | Raised a possible broadcast issue | Suggested checking whether the wrapper exposes `emit_to` | Accepted `emit_to` |
| Stop processes | Favored an application-wide action | Left open | Flagged missing ownership information in the command palette |

**Follow-up.** Compile the handler against the pinned Tauri version. Open two windows, cancel one close request, and record which window receives the event. Decide separately which processes each window owns.

## Escape in stacked dialogs

> Escape currently closes every modal in a set. How can it dismiss only the topmost dialog?

| Reviewer | State | Keyboard handling |
| --- | --- | --- |
| Codex | Keep a stack alongside the set | Each listener checks whether its modal is on top |
| Gemini | Replace the set with an ordered array | Check the last item before closing |
| Amp | Register escape handlers in a dedicated stack | Use one global dispatcher |

**Follow-up.** Test two open dialogs, repeated Escape presses, and unmounting a dialog out of order. A single keypress must dismiss exactly one dialog and restore focus to the right element.

## Terminal file drops and image paste

> Should a ghostty-web terminal render images inline or insert file paths?

Reviewers suggested escaping dropped paths and saving pasted images to temporary files. They disagreed about whether the web renderer supported Kitty graphics. Claude Opus and Codex questioned support in the Canvas renderer. Gemini Pro suggested relying on built-in support.

**Follow-up.** Trace one image through the exact web build, from the parser to the renderer. Check path quoting, temporary file permissions, and cleanup independently of image rendering.

## Refactoring a Rust detection module

> How should a 1,200-line detection module manage lazy file checks, deduplication, and orchestration rules?

Claude, Gemini, and Codex favored splitting the module, caching file checks, and grouping related detection state. They saw little benefit in a general rules language. Codex also flagged name-only deduplication in polyglot repositories and an overly broad Procfile exclusion.

**Follow-up.** Add fixtures for two ecosystems with overlapping names and a project where a Procfile covers only one service. Run them before moving code so behavioral fixes stay distinct from the refactor.

## Upgrading ghostty-web from 0.3.0 to 0.4.0

> Which assumptions in the upgrade plan need direct verification?

| Reviewer observation | Suggested check |
| --- | --- |
| A changed WASM export might resolve the `getLine()` issue | Reproduce the original failure on both versions |
| Two layers might answer cursor position queries | Trace a query and count replies |
| An input patch might interrupt composition | Exercise an input method editor while composing text |
| The `renderer.metrics` workaround looks fragile | Check the field against the new build before migrating consumers |

The reviewers proposed a compatibility check before the upgrade and separate migration phases. Keeping a regression case for each assumption makes that recommendation testable.
