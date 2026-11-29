# Hermes Stage

Hermes Stage is a terminal-based, multi-profile bot room for Hermes Agent. Running
`hermes stage` opens one shared transcript on a **gateway-owned hosted room**: the
`STAGE` view shows the full room, while each profile tab is a lens over the same
conversation.

The room is durable and room-first. Stage does not create one session per profile
per launch. It creates (or adopts) one room id, and each member's turns land on a
hidden `Group: <room>` session in that member's own profile store.

Messages are public room messages. Address one profile with `@name`; there is no
broadcast address.

## What it gives you

- One gateway-owned room instead of one session per profile.
- Profile tabs that act as display lenses over the same transcript.
- Hidden per-member room sessions (source `bot_room`, title `Group: <room>`) that
  never appear in the session picker.
- Durable room identity: relaunching Stage reuses the same room and member sessions.
- Approvals surfaced as in-room cards and answered through `groups.approve`.
- Sleep/awake presence: the default profile is awake; other members start dim and
  wake on focus, mention, a member turn, or a due cron job, then sleep again after
  the cron hold when idle.
- The profile feed: public Bot Chat speech, cron reports, and background-process /
  delegation notifications mirrored from each profile's `state.db`.
- A focused status board for each profile, fed by `groups.state` member activity,
  with the model and the brain's `cap n/n serial` label.
- Local transcript persistence across Stage restarts.
- Serial rounds and reply budgets enforced by the gateway's Discussion policy.
- `/stop` and `/continue` through the native `groups.stop` / `groups.continue` controls.
- Failures are surfaced as notices instead of silently swallowed.
- A configurable roster of Hermes profiles.

## Requirements

- Hermes Agent with the native hosted-room surface (`groups.create`, `groups.log`,
  `groups.state`, `groups.send`). This install's gateway exposes it.
- **Node 22.5+** on `PATH` (Node 26 tested).
- The Stage dependencies `ink`, `react`, and `string-width` installed once with npm.
- Each non-default profile must be seatable by the owning gateway. A profile-bound
  connection (Stage's default connection) seats its own profile plus entries in
  `hosted_rooms.profiles`:

```yaml
hosted_rooms:
  profiles:
    nei: /home/<user>/.hermes/profiles/nei
```

  A host-scoped connection (Desktop's shared socket) seats served siblings without
  entries. Stage uses a profile-bound connection, so the entries are required for
  a multi-profile room.

## Install

From a local checkout:

```sh
cd ~/.hermes/plugins/hermes-stage/stage
npm install --no-audit --no-fund
cd ~/.hermes/plugins/hermes-stage
hermes plugins enable hermes-stage
```

## Quick start

```sh
hermes stage
```

The default profile is always first. Other profiles are included from
`profiles.list`; no profile names are hardcoded.

To limit or order the roster:

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes stage
```

Use `HERMES_STAGE_PROFILES=all` for the full roster.

## Using the room

- Type a message and press **Enter**. Stage sends it with `groups.send`.
- A bare message in `STAGE` triggers the gateway's round-0 responders (everyone when
  nobody is mentioned).
- A bare message in a profile lens prefixes that member's `@handle`, so only that
  member is routed.
- `@name` routes the message through the gateway's member handles. Display names are
  normalized to profile handles before sending.
- `@all` / `@everyone` are handled by the gateway.
- **Tab / Shift+Tab** cycles profile lenses.
- **Esc** returns to the `STAGE` room.
- **Shift+Arrow** changes the focused profile.
- **`@focus`** opens the profile picker.
- **PgUp / PgDn** and the mouse wheel scroll the transcript.
- **`/stop`** asks the gateway to stop the room's live work.
- **`/continue`** grants one more budget after a bounded discussion.

Approval cards use number keys, Up/Down plus Enter, or Esc to deny. Existing
`a` / `d` shortcuts remain available.

## Polling and streaming

Like Desktop's canonical group workspace, Stage polls `groups.state` and
`groups.log` every 2 s while the room is open. Member transcripts render when their
`message.member` event lands; tool progress is shown from `groups.state` member
activity. The gateway does not stream token deltas to a hosted-room client, so there
is no per-token preview.

## Discussion limits

The gateway's hosted Discussion policy enforces rounds and replies. Configure it in
the root home that holds the room store (`~/.hermes/config.yaml` beside
`state.db`):

```yaml
hosted_rooms:
  discussion:
    max_rounds: 3
    max_messages: 30
```

`max_messages` must be at least the number of members you expect to reply in one
round. The member roster itself is bounded by the store's 128-member storage cap.

## Documentation

- [Documentation home](docs/index.md)
- [Getting started](docs/getting-started.md)
- [Using Stage](docs/using-stage.md)
- [Configuration](docs/configuration.md)
- [Architecture](docs/architecture.md)
- [Development](docs/development.md)
- [Security and disclosures](docs/security.md)
- [Changelog](CHANGELOG.md) — release history.

## Version

Current release: **0.67.1**

## License

MIT. See [LICENSE](LICENSE).
