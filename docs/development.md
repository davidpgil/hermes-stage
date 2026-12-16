# Development

This page covers repository layout, tests, release versions, and the pre-commit hook.

## Repository layout

```text
README.md              New-user guide
docs/                  Documentation
plugin.yaml            Plugin manifest and version
stage/entry.mjs        Stage bootstrap, main loop, and test re-export surface
stage/stage-config.mjs Environment, roster, and path constants
stage/gateway-client.mjs Gateway ticket, grant cache, and WebSocket RPC client
stage/stage-model.mjs  Transcript persistence, skin theme, turn bubbles, lens model
stage/stage-chrome.mjs Boot banner, feature/help panels, and boot frame
stage/hosted-room.mjs  Hosted-room React hook (gateway, turns, presence, feed, cron)
stage/stage-app.mjs    Stage root component (frame, rail, transcript, composer, input)
stage/plugin-room.mjs  PluginRoom driver (sessions, approvals, dispatch)
stage/room-protocol.mjs Room constants, runtime projections, mentions, prompt assembly
stage/room-event-store.mjs Room sequence, cursor, bounded event log, subscribers
stage/discussion-scheduler.mjs Round loop and bounded/stop settlement
stage/turn-runner.mjs  Member turn serialization, admission binding, stream frames
stage/turn-parts.mjs   Turn-part assembly and stream projection
stage/capacity.mjs     Display-only capacity gate helpers
stage/profile-capacity.py  Profile-scoped capacity broker (model block + scoped key via agent.secret_scope; local/LAN probe)
stage/profile-capacity.mjs Node wrapper for the broker
stage/host-grant.py    Host-scoped gateway ticket via documented CLI
stage/reconnect.mjs    Bounded reconnect policy
stage/status.mjs       Status-board source resolution
stage/rpc-retry.mjs    Retry policy for idempotent RPC reads
stage/cron-watch.mjs   Non-LLM cron due-time watcher
stage/presence.mjs     Awake/sleep hold and expiry state
stage/profile-feed.mjs Public profile speech, cron, and notification feed
stage/ticket-broker.py  Warm host-scoped gateway ticket broker
stage/room-members.mjs Frozen roster member-list helpers
stage/commands.mjs     Composer slash and @ catalog rows
stage/transcript-model.mjs Pure line-budget, ordering, timeline, and scrollbar math
stage/text-utils.mjs   Width, truncation, wrapping, and contrast helpers
stage/click-area.mjs   Shared Ink click-area measurement hook
stage/tool-labels.mjs  Tool-name and activity labels
stage/rail.mjs         Profile rail, tab order, and indicators
stage/status-board.mjs Panel bar and focused-profile data row
stage/composer.mjs     Composer editing helpers and composer view
stage/paste.mjs        Large-paste chip labels, span edits, and token expansion
stage/wheel.mjs        Stock wheel acceleration and precision-wheel state
stage/bubble.mjs      Dialogue bubble, mentions, tool cards, and inline diffs
stage/approval-card.mjs Approval card, key handling, and screen-budget layout
stage/scroll-columns.mjs Scrollbar, blank spacer, and timeline rail
stage/clipboard.mjs   OSC 52 and xclip clipboard helpers
stage/persistence.mjs  Transcript persistence and interrupted-turn marking
stage/status-refresh.mjs  Idle status-refresh policy
stage/package.json     JavaScript package metadata
scripts/               Installation, reset, hook, and PR-text helpers
scripts/hermes-stage   Fast launcher that skips the Hermes CLI plugin loader
scripts/pr-text-gate.sh Public-surface check for PR body/comment text
.githooks/pre-commit   Tracked sanitization/docs gate
.githooks/commit-msg   Refuses private markers in commit messages
.githooks/pre-push     Refuses pushing tests or private markers
```

Local test files live in `stage/tests/`. They are intentionally untracked and are
never published: the pre-commit hook refuses staged test files, the pre-push hook
refuses any ref whose tree contains them, and `.gitignore` keeps them out.

## Tests

```sh
node --check stage/entry.mjs
npm --prefix stage test
hermes plugins validate .
git diff --check
```

The tests cover delta assembly, tool-part updates, approval key dispatch and answer
routing (including the canonical `approval.respond` payload and the room driver's
`prompt_id`/`execution_generation` projection), skin-driven acknowledgements, mention
tokenization, and display-only capacity gates
(normalization, gate limits, serial/parallel), plus the
reconnect policy (backoff, attempt budget, terminal-error classification), the status
resolver (focused/primary/placeholder and configured-model fallback), and the RPC retry
policy (retryable vs semantic errors, attempt budget), lazy profile loading, persistence
(interrupted-turn marking), the idle status-refresh policy, dialog sizing
(approval truncation and picker height budgets), the profile-scoped skill catalog
filter and centered approval layout, the skill-turn request shape
(`commands.catalog`, `slash.exec`, expanded `prompt.submit`), the profile-lens peer
summary, bubble line budgets, timestamp ordering,
`review.summary` binding, `skills.changed` catalog revision, and
`session.redirect` / `session.interrupt` busy-control paths. The suite is local-only and is not part
of the published repository.

## Versioning

The release version must agree across:

- `plugin.yaml`
- `stage/package.json`
- `stage/package-lock.json`
- `stage/stage-config.mjs` (`STAGE_VERSION`)
- `README.md` (`Current release`)
- `CHANGELOG.md` (entry for the current version)

The pre-commit hook checks these values and refuses a version bump without a matching
changelog entry.

## Changelog

`CHANGELOG.md` is required. Every code, release-surface, script, or hook change must
stage a changelog update in the same commit, and a version bump must add a
`## [<version>]` section.

The plugin manifest's external Node check requires Node 22.5+ to match the
`node:sqlite` dependency used by the profile feed.

## Git hooks

Enable the tracked hooks once per checkout:

```sh
scripts/install-hooks.sh
```

The hooks enforce:

- no private paths, credentials, fixed profile counts, local example names, or
  private design-note markers in staged content;
- the commit-message hook applies the same public-surface gate to commit messages;
- local project/crew and topology names come from an optional ignored
  `.private-sanitize.txt` denylist, so those names are not published in the hook
  itself;
- tests are local-only: the pre-commit hook refuses staged test files and the
  pre-push hook refuses any ref whose tree contains them or private markers;
- version consistency across the release surface;
- a staged README update when code changes are staged;
- at least one staged documentation update when code changes are staged;
- required new-user README sections and documentation links;
- documentation coverage for `pass_ack`, blue mentions, and gray tool-call styling.

Do not use `--no-verify` to bypass a violation you introduced. Fix the flagged file
and stage the documentation update.

## PR text gate

Git hooks cover repository content and commit messages, not GitHub PR bodies or
comments. Before posting text manually, run:

```sh
scripts/pr-text-gate.sh "PR comment" body.md
# or
scripts/pr-text-gate.sh "PR comment" < body.md
```

The gate checks private paths/credentials, fixed profile counts, and local/private
markers from the ignored denylist. It prints only a generic diagnostic, not the
matched line, so a secret is not echoed. `scripts/hermes-catalog-pr.sh` applies the
gate to its generated catalog body before editing or creating a PR.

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
- `--dry-run` prints the planned branch and PR without changing GitHub.

The helper is idempotent: if the catalog already pins the release, it exits 0; if an
open PR for that release exists, it returns that PR URL instead of creating a duplicate.

The pre-commit hook requires this helper to exist and be documented here.

## Release checklist

1. Update code and tests.
2. Update README and docs.
3. Bump the version in all release surfaces.
4. Run the test battery.
5. Commit; the pre-commit hook must pass.
6. Push the plugin release to GitHub.
7. Run `scripts/hermes-catalog-pr.sh` and link the resulting Hermes catalog PR.

Editing plugin files changes PM's plugin input stamp. After a plugin change, run
`hermes pm install` so the next launch does not spend time in a dependency sync.
