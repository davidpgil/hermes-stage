# Development

This page covers repository layout, tests, release versions, and the hooks.

## Repository layout

```text
README.md                  How to use and a flowchart; details live in docs/
docs/                      Documentation
plugin.yaml                Plugin manifest and version
__init__.py                Plugin host: CLI, room tools, stage-fold, hooks
refuse_default_worker.py   pre_tool_call stand-in rewrite and dispatch guards
skills/stage-protocol/SKILL.md  Bundled coordinator and worker protocol skill
stage/entry.mjs            Bootstrap, main loop, and test re-export surface
stage/stage-config.mjs     Environment, roster, and path constants; `reloadConfig()` recomputes them
stage/stage-layout.mjs     Pure body widths, render memoization, and cache hashing
stage/check-syntax.mjs     Deterministic JS and Python syntax gate (`npm run lint`)
stage/cli_env.py           Shared CLI environment for host-grant.py and ticket-broker.py
stage/broker_paths.py      Shared broker socket and lock paths
stage/gateway-client.mjs   Gateway ticket, grant cache, and WebSocket RPC client
stage/stage-model.mjs      Transcript persistence, skin theme, turn bubbles, lens model
stage/stage-chrome.mjs     Boot banner and boot frame
stage/hosted-room.mjs      Hosted-room React hook (gateway, turns, presence, feed, cron)
stage/room-sessions.mjs    Session cache, subscriptions, and idle eviction
stage/room-approvals.mjs   Approval cards and the canonical approval.respond payload
stage/room-queues.mjs      Discussion queue, paused discussions, failed-submit retry
stage/room-events.mjs      Gateway event-to-transcript projection
stage/room-boot.mjs        Gateway connection boot and reconnect lifecycle
stage/use-room-presence.mjs Presence holds and the roster/status projection
stage/use-room-feed.mjs    Profile feed, cron wakes, and the board mirror
stage/use-room-threads.mjs Thread membership and the rail thread list
stage/feed-worker.mjs      Off-main-thread board and profile-state reads
stage/stage-app.mjs        Stage root component (frame, rail, transcript, composer, input)
stage/stage-input.mjs      Keyboard input handler
stage/stage-transcript.mjs Pure bubble render and height helpers
stage/stage-menus.mjs      Picker menu
stage/stage-panels.mjs     Approval spacer and transcript filler
stage/plugin-room.mjs      PluginRoom driver (sessions, approvals, dispatch)
stage/room-protocol.mjs    Room constants, runtime projections, mentions, prompt assembly
stage/room-dialogue.mjs    Persistent per-member dialogue cursors and prompt-recap log
stage/room-event-store.mjs Room sequence, cursor, bounded event log, subscribers
stage/discussion-scheduler.mjs Round loop and bounded or stopped settlement
stage/turn-runner.mjs      Member turn serialization, admission binding, stream frames
stage/turn-parts.mjs       Turn-part assembly and stream projection
stage/capacity.mjs         Display-only capacity gate helpers
stage/profile-capacity.py  Profile-scoped capacity broker
stage/profile-capacity.mjs Node wrapper for the broker
stage/host-grant.py        Host-scoped gateway ticket via documented CLI
stage/reconnect.mjs        Bounded reconnect policy
stage/status.mjs           Status-board source resolution
stage/rpc-retry.mjs        Retry policy for idempotent RPC reads
stage/cron-watch.mjs       Non-LLM cron due-time watcher
stage/presence.mjs         Awake and sleep hold state
stage/profile-feed.mjs     Public profile speech, cron, notification feed, and delegated leaves
stage/profile-feed-worker.mjs  Off-thread SQLite reader; keeps one connection per database
stage/ticket-broker.py      Warm host-scoped gateway ticket broker
stage/room-members.mjs     Frozen roster member-list helpers
stage/commands.mjs         Composer slash and @ catalog rows
stage/transcript-model.mjs Line-budget, ordering, timeline, and scrollbar math
stage/text-utils.mjs       Width, truncation, wrapping, and contrast helpers
stage/click-area.mjs       Shared Ink click-area measurement hook
stage/tool-labels.mjs      Tool-name and activity labels
stage/rail.mjs             Profile rail, tab order, and indicators
stage/rail-cursors.mjs     Pure rail colors, tab indicators, metrics, and ordering
stage/status-board.mjs     Panel bar, focused-profile data row, and leaf panel
stage/composer.mjs         Grapheme-cursor editing helpers and composer view
stage/composer-host.mjs    Grapheme-cursor draft store and the host that paints it
stage/paste.mjs            Large-paste chip labels, span edits, and token expansion
stage/wheel.mjs            Wheel acceleration and precision-wheel state
stage/bubble.mjs           Dialogue bubble, mentions, tool cards, and inline diffs
stage/approval-card.mjs    Approval card, key handling, and screen-budget layout
stage/scroll-columns.mjs   Scrollbar, blank spacer, and timeline rail
stage/stream-paint.mjs     In-place paint for a streaming bubble whose height is unchanged
stage/box-metrics.mjs      Screen-space box measurement with ancestor content offsets and clips
stage/clipboard.mjs        OSC 52 and xclip clipboard helpers
stage/persistence.mjs      Transcript persistence and interrupted-turn marking
stage/status-refresh.mjs   Idle status-refresh policy
stage/kanban-mirror.mjs    Read-only board events and worker marks
stage/room-registry.mjs    Thread ids, room registry, rail targets
stage/summary-chain.mjs    Folded room state head
stage/stock-commands.mjs   RPC-backed composer commands
stage/runtime-budget.mjs   Wake limiter and token budget
stage/prompt-ledger.mjs    Per-turn prompt-size ledger
stage/profile-settings.mjs Per-profile config.get / skin payload
stage/group-write.mjs      Group registry write helper
stage/group-registry.py    Plugin-store writer for group threads
stage/stage-lock.mjs       Single-process Stage lock
stage/package-lock.json    Locked JavaScript dependencies
stage/package.json         JavaScript package metadata
scripts/reset-stage-room.sh  Clear live `hermes-stage-room*.json` thread files
scripts/check-markdown-curation.sh  Markdown size and line-length gate
scripts/                   Installation, reset, hook, and PR-text helpers
scripts/hermes-stage       Fast launcher that skips the Hermes CLI plugin loader
scripts/pr-text-gate.sh    Public-surface check for PR body and comment text
.githooks/pre-commit       Tracked sanitization and docs gate
.githooks/commit-msg       Refuses private markers in commit messages
.githooks/pre-push         Refuses pushing tests or private markers
```

The extracted stores take only the state they use; unused constructor options
are not passed.

Local test files live in `stage/tests/`. They are intentionally untracked and
never published. The pre-commit hook refuses staged test files, the pre-push
hook refuses any tree that contains them, and `.gitignore` keeps them out.

## Tests

```sh
node --check stage/entry.mjs
npm --prefix stage run lint
npm --prefix stage test
hermes plugins validate .
git diff --check
```

`npm run lint` runs `node --check` over every Stage `.mjs` and `py_compile` over
the plugin Python sources. `npm test` also runs the local Python checks. The tests cover turn-part assembly, tool-part updates, approval dispatch and
answers, mention parsing, capacity gates, reconnect policy, status
resolution, RPC retry, lazy profile loading, persistence, room-dialogue catch-up
and restored-recap seeding, the 0.99.11 room-state migration, idle refresh, dialog
sizing, the skill catalog and skill-turn request shape, the profile-lens peer
summary, bubble line budgets, timestamp ordering, `review.summary` binding,
`skills.changed`, and the redirect and interrupt paths. The suite is local-only
and is not part of the published repository.

A boot-path regression check in `packaging.test.mjs` asserts that every
room-registry name used in `hosted-room.mjs` is imported; a missing import in
the hook's boot path leaves the title screen on `CONNECTING…` because the
connect effect's catch swallows the `ReferenceError` into the room notice. Run
the launcher once after touching the hook: the title screen must reach
`PRESS SPACE TO BEGIN`.

Local verification is the 1.0 support model: the repository carries no GitHub test
workflow, and the local suite, `hermes plugins validate .`, and the tracked
pre-commit gate are the release evidence. For a fully green local run with the
environment-gated tests enabled, set `HERMES_STAGE_ROOT`, `HERMES_STAGE_PY`,
`HERMES_STAGE_PYTHONPATH`, and `FORCE_COLOR=3`.

## Dependencies

`README.md` must list the plugin's runtime, package, optional, and test-only
dependencies. The pre-commit hook refuses a README without a `## Dependencies`
section. Keep the list in step with `plugin.yaml` (`external_dependencies`,
`python_dependencies`) and `stage/package.json`; `stage/package-lock.json` pins
the exact versions.

The `scripts/hermes-stage` launcher runs Python in isolated mode (`-I`). This
ignores `PYTHONHOME` and `PYTHONPATH` from the caller's shell, which otherwise
can break interpreter startup before the launcher runs. The launcher also drops
`PYTHONPATH` from the child environment and sets `HERMES_STAGE_PYTHONPATH`
explicitly for the helpers it spawns. The launcher resolves `node` from
`HERMES_STAGE_NODE`, then `PATH`, then `~/.hermes/tools/node-*/bin/node`.

## Versioning

The release version must agree across:

- `plugin.yaml`
- `stage/package.json`
- `stage/package-lock.json`
- `stage/stage-config.mjs` (`STAGE_VERSION`)
- `README.md` (`Current release`)
- `CHANGELOG.md` (entry for the current version)

The pre-commit hook checks these values and refuses a version bump without a
matching changelog entry. The current release is 1.22.2.

The plugin manifest's external Node check requires Node 22.5+, matching the
`node:sqlite` dependency used by the profile feed.

## Changelog

`CHANGELOG.md` is required. Every code, release-surface, script, or hook change
must stage a changelog update in the same commit. A version bump must add a
`## [<version>]` section.

## Git hooks

Enable the tracked hooks once per checkout:

```sh
scripts/install-hooks.sh
```

The hooks enforce these rules:

- no private paths, credentials, fixed profile counts, local example names, or
  private design-note markers in staged content;
- the commit-message hook applies the same public-surface gate to commit messages;
- local project, crew, and topology names come from an optional ignored
  `.private-sanitize.txt` denylist;
- tests are local-only: the pre-commit hook refuses staged test files and the
  pre-push hook refuses any ref whose tree contains them or private markers;
- version consistency across the release surface;
- a staged README update when code changes are staged;
- at least one staged documentation update when code changes are staged;
- required README sections (`How to use`, `How it works`, mermaid flowchart) and documentation links;
- documentation coverage for `pass_ack`, blue mentions, and gray tool-call styling;
- markdown curation: staged `*.md` files must stay within their size budgets
  (`README.md` 20 KiB, `docs/*.md` 48 KiB, `CHANGELOG.md` 256 KiB) and carry no
  line longer than 1000 characters. The private design document has its own
  32 KiB budget in the private goal-sync helper.

Do not use `--no-verify` to bypass a violation. Fix the flagged file and stage
the documentation update.

## PR text gate

Git hooks cover repository content and commit messages, not GitHub PR bodies or
comments. Before posting text by hand, run:

```sh
scripts/pr-text-gate.sh "PR comment" body.md
# or
scripts/pr-text-gate.sh "PR comment" < body.md
```

The gate checks private paths, credentials, fixed profile counts, and local or
private markers from the ignored denylist. It prints a generic diagnostic, not
the matched line, so a secret is not echoed.
`scripts/hermes-catalog-pr.sh` applies the gate to its generated catalog body
before editing or creating a PR.

## Hermes catalog release

The catalog release is part of the release workflow:

```sh
scripts/hermes-catalog-pr.sh --check
scripts/hermes-catalog-pr.sh
```

- `--check` verifies that `NousResearch/hermes-agent` already pins the current
  plugin version and commit SHA.
- Without flags, the helper syncs the fork, updates
  `plugin-catalog/hermes-stage.yaml`, and opens or returns the catalog PR.
- The pull request body is fixed. It starts with Major Features and
  Improvements from `docs/catalog-highlights.md`, then every changelog section
  after the version currently pinned on upstream `main`, through the version
  being submitted. Rewrite `docs/catalog-highlights.md` for that span before
  running the helper. The helper does not invent the highlights.
- `--dry-run` prints the planned branch and PR without changing GitHub.

The helper is idempotent. If the catalog already pins the release, it exits 0.
If an open PR for that release exists, it returns that PR URL instead of creating
a duplicate. The pre-commit hook requires this helper to exist and to be
documented here.

## Release checklist

1. Update code and tests.
2. Update README and docs; keep markdown curated (the pre-commit gate enforces size and line limits).
3. Bump the version in all release surfaces.
4. Run the test battery with all environment-gated settings.
5. Commit and let the pre-commit hook pass.
6. Push the plugin release to GitHub.
7. Run `scripts/hermes-catalog-pr.sh` and link the resulting catalog PR.

Editing plugin files changes PM's plugin input stamp. After a plugin change, run
`hermes pm install` so the next launch does not spend time in a dependency sync.
