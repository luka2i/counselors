# Counselors fork review, 12 December 2026

**Next change to borrow:** explicit base-branch reviews from jim-at-jibba. The other leading candidates are GitHub Copilot and a text-only OpenRouter profile. No inspected branch contained a shared refresh mechanism for all nine model sources.

## Scope and method

The public [fork network](https://github.com/aarondfrancis/counselors/forks) listed 31 forks including [luka2i/counselors](https://github.com/luka2i/counselors/tree/7532e96). The [GitHub API](https://api.github.com/repos/aarondfrancis/counselors/forks?per_page=100) showed no additional child forks. This snapshot excludes our own fork and covers all 30 peers, including renamed repositories.

I fetched 162 branch heads (52 distinct tips) without checking out or running third-party code. I compared commit histories against [upstream main](https://github.com/aarondfrancis/counselors/tree/ddf0a2476d95939cb161c187d195283e358a9a65), compared changed paths from the merge base, and read relevant implementations against our v0.7.0 code. This is a feature review. Runtime compatibility and safety still need testing before adoption.

- 36 branches in 13 forks contained commits outside upstream main. Only 6 forks had those commits on their default branch.
- 17 forks had no such commits on any published branch. A branch can lag upstream and still be in this group.
- Counts describe Git history. Shared commits, dependency updates and merge commits do not necessarily represent distinct features.

## Ideas worth adapting

1. **Committed branch changes.** The [diff selector](https://github.com/jim-at-jibba/counselors/blob/3d7ff75ae3eaba0d82f1dcfef566bdc140c0fc3c/src/core/context.ts) supports working, branch and automatic modes. Require a deliberate base for branch reviews because a tracking ref may already equal HEAD. Keep working-tree scope by default. Use the [capability descriptions](https://github.com/jim-at-jibba/counselors/blob/3d7ff75ae3eaba0d82f1dcfef566bdc140c0fc3c/src/core/capabilities.ts) to explain restrictions without granting extra Git access.
2. **GitHub Copilot.** The [Copilot adapter](https://github.com/jim-at-jibba/counselors/blob/3d7ff75ae3eaba0d82f1dcfef566bdc140c0fc3c/src/adapters/copilot.ts) is a useful starting point. Test current output formats, non-interactive authentication, permission denials and cancellation before enabling strict mode.
3. **OpenRouter and compatible endpoints.** Study the [adapter](https://github.com/skinnyandbald/counselors/blob/5a067755eb72d40519cbe1ca56570fc48cf177ce/src/adapters/openrouter.ts) and [wrapper](https://github.com/skinnyandbald/counselors/blob/5a067755eb72d40519cbe1ca56570fc48cf177ce/scripts/openrouter-agent.mjs). Reuse our explicit inline report handling. Never expand arbitrary file references from model text. Scope the URL and credentials together. Related changes cover [custom CAs and endpoints](https://github.com/jnavarrete-ep/counselors/blob/2b24ea1887cd736f259a3c3b2a911bf9d8f441ad/src/core/executor.ts) and [Gemini overrides](https://github.com/philippgrimm/counselors/blob/cb248b00e9200f262ee8928b3850ca15a1ed3fa3/src/core/executor.ts).
4. **Kiro CLI.** The [Kiro adapter](https://github.com/deanlj-dev/counselors/blob/9575a78235a28cb812548ce69b17eb691ecd29cc/src/adapters/kiro-cli.ts) trusts web tools. Start with a restricted, opt-in tool list and verify denied actions on a real CLI before promising enforcement.
5. **Maintenance.** Consider [trusted npm publishing](https://github.com/skinnyandbald/counselors/blob/5a067755eb72d40519cbe1ca56570fc48cf177ce/.github/workflows/release-npm.yml) if npm registry distribution becomes a goal. Keep [Context7 lookups](https://github.com/skinnyandbald/counselors/blob/5a067755eb72d40519cbe1ca56570fc48cf177ce/src/commands/skill.ts) opt-in since they can send data to a separate service.

## Already covered

- [Antigravity](https://github.com/kiruna-labs/counselors/blob/e601a0355b54cfd08b2b39e02705a24a46ee5200/src/adapters/antigravity.ts) and permission reporting, [Amp cleanup](https://github.com/Joehoel/counselors/blob/413ade0372b4e0c8a7b23fa313eca7dc90ff978d/src/core/executor.ts), [OpenCode](https://github.com/markjaquith/counselors/blob/1da4098d66cdb1413d44ed96598a438fabc4fdbc/src/adapters/opencode.ts), [round delays](https://github.com/zharinov/counselors/blob/97f0b855401be93accaecaf5edc0d1ff11372dd3/src/core/loop.ts) and [legacy Cursor handling](https://github.com/theblindfrog/counselors/blob/691f452744aef9a81585dea9976b05de22968017/src/adapters/cursor-agent.ts) have equivalents in our [changelog](../CHANGELOG.md). Implementations differ.
- Static preset updates can still inform offline defaults. The [v0.8.0 plan](roadmap-v0.8.0.md) prioritizes refreshing installed catalogs so normal model changes no longer require a release.

## Inventory

Each link pins a representative branch tip. For forks with changes only on topic branches, the link targets a topic branch. “Ahead” counts branches with commits outside upstream main. “Default” counts those commits on the default branch.

| Fork | Branches | Ahead | Default | Assessment |
| --- | ---: | ---: | ---: | --- |
| [deanlj-dev/counselors](https://github.com/deanlj-dev/counselors/tree/9575a78235a28cb812548ce69b17eb691ecd29cc) | 11 | 1 | 0 | Evaluate Kiro after verifying tool permissions. |
| [gupsammy/counselors](https://github.com/gupsammy/counselors/tree/a5fcd9b292e8dc5da955d41c444382dea7f9eb43) | 3 | 2 | 5 | Use catalog refresh for Codex and Gemini preset updates. |
| [jim-at-jibba/counselors](https://github.com/jim-at-jibba/counselors/tree/3d7ff75ae3eaba0d82f1dcfef566bdc140c0fc3c) | 2 | 2 | 7 | Prioritize branch reviews, then GitHub Copilot. OpenCode is covered. |
| [jnavarrete-ep/counselors](https://github.com/jnavarrete-ep/counselors/tree/2b24ea1887cd736f259a3c3b2a911bf9d8f441ad) | 10 | 1 | 2 | Consider private CAs and provider endpoints with per-profile scope. |
| [Joehoel/counselors](https://github.com/Joehoel/counselors/tree/413ade0372b4e0c8a7b23fa313eca7dc90ff978d) | 2 | 1 | 0 | Amp process cleanup is covered in v0.6.1. |
| [kiruna-labs/counselors](https://github.com/kiruna-labs/counselors/tree/e601a0355b54cfd08b2b39e02705a24a46ee5200) | 18 | 9 | 19 | Antigravity and permission checks are covered. Keep dependency reviews separate from automatic approvals. |
| [larskoole/counselors](https://github.com/larskoole/counselors/tree/ea557e2469c131ca15899798b1c308b3022c7a09) | 3 | 1 | 0 | Keep argument-based Windows spawning. Avoid a general shell fallback. |
| [markjaquith/counselors](https://github.com/markjaquith/counselors/tree/1da4098d66cdb1413d44ed96598a438fabc4fdbc) | 2 | 1 | 0 | OpenCode and its restricted tool policy informed v0.7.0. |
| [philippgrimm/counselors](https://github.com/philippgrimm/counselors/tree/cb248b00e9200f262ee8928b3850ca15a1ed3fa3) | 11 | 1 | 0 | Scope Gemini and other base URL overrides to one provider. |
| [skinnyandbald/counselors](https://github.com/skinnyandbald/counselors/tree/5a067755eb72d40519cbe1ca56570fc48cf177ce) | 22 | 13 | 142 | OpenRouter, npm publishing and optional documentation lookup merit separate evaluations. |
| [Snaver/counselors](https://github.com/Snaver/counselors/tree/41cc67e0792a3a8c261d4f688d54c439e94543cf) | 3 | 2 | 1 | Use catalog refresh for Gemini preset updates. |
| [theblindfrog/counselors](https://github.com/theblindfrog/counselors/tree/691f452744aef9a81585dea9976b05de22968017) | 2 | 1 | 0 | Keep legacy Cursor compatibility under Grok Build as in v0.7.0. |
| [zharinov/counselors](https://github.com/zharinov/counselors/tree/97f0b855401be93accaecaf5edc0d1ff11372dd3) | 11 | 1 | 0 | Round delays are available in v0.7.0. A terminal countdown is optional. |
| [0xSojalSec/1-peompt-parallel-](https://github.com/0xSojalSec/1-peompt-parallel-/tree/ddf0a2476d95939cb161c187d195283e358a9a65) | 1 | 0 | 0 | No commits outside upstream main. |
| [abdullahatrash/counselors](https://github.com/abdullahatrash/counselors/tree/8f418fbce89258fb14e5c5844f245392d78694ee) | 1 | 0 | 0 | No commits outside upstream main. |
| [afrIOkaner/counselors](https://github.com/afrIOkaner/counselors/tree/ddf0a2476d95939cb161c187d195283e358a9a65) | 1 | 0 | 0 | No commits outside upstream main. |
| [Anhmike/counselors](https://github.com/Anhmike/counselors/tree/ab059da09b20ff56c6f152cc183789e1224f67ef) | 1 | 0 | 0 | No commits outside upstream main. |
| [Anteros79/counselors](https://github.com/Anteros79/counselors/tree/ab059da09b20ff56c6f152cc183789e1224f67ef) | 1 | 0 | 0 | No commits outside upstream main. |
| [CallMeFabioo/counselors](https://github.com/CallMeFabioo/counselors/tree/ab059da09b20ff56c6f152cc183789e1224f67ef) | 1 | 0 | 0 | No commits outside upstream main. |
| [cipriantepes/counselors](https://github.com/cipriantepes/counselors/tree/ddf0a2476d95939cb161c187d195283e358a9a65) | 10 | 0 | 0 | No commits outside upstream main. |
| [connecteev/counselors](https://github.com/connecteev/counselors/tree/ddf0a2476d95939cb161c187d195283e358a9a65) | 10 | 0 | 0 | No commits outside upstream main. |
| [m8e/counselors](https://github.com/m8e/counselors/tree/ddf0a2476d95939cb161c187d195283e358a9a65) | 1 | 0 | 0 | No commits outside upstream main. |
| [mattdfloyd/counselors](https://github.com/mattdfloyd/counselors/tree/62d55c40fb4e19b135a316843e64e95d6c27709e) | 2 | 0 | 0 | No commits outside upstream main. |
| [nano-ade/counselors](https://github.com/nano-ade/counselors/tree/ddf0a2476d95939cb161c187d195283e358a9a65) | 10 | 0 | 0 | No commits outside upstream main. |
| [renowncoder/ai-agents-counselors-parallel-prompts](https://github.com/renowncoder/ai-agents-counselors-parallel-prompts/tree/ddf0a2476d95939cb161c187d195283e358a9a65) | 10 | 0 | 0 | No commits outside upstream main. |
| [richard-shan/counselors](https://github.com/richard-shan/counselors/tree/ddf0a2476d95939cb161c187d195283e358a9a65) | 1 | 0 | 0 | No commits outside upstream main. |
| [rubendn/counselors](https://github.com/rubendn/counselors/tree/6ed2cbf82dcb0dc9677e023d5857df40f0d2f3ce) | 2 | 0 | 0 | No commits outside upstream main. |
| [shrwnsan/counselors](https://github.com/shrwnsan/counselors/tree/62d55c40fb4e19b135a316843e64e95d6c27709e) | 1 | 0 | 0 | No commits outside upstream main. |
| [syntax-syndicate/counselors](https://github.com/syntax-syndicate/counselors/tree/ab059da09b20ff56c6f152cc183789e1224f67ef) | 8 | 0 | 0 | No commits outside upstream main. |
| [TheOneTrueNiz/counselors](https://github.com/TheOneTrueNiz/counselors/tree/ddf0a2476d95939cb161c187d195283e358a9a65) | 1 | 0 | 0 | No commits outside upstream main. |
