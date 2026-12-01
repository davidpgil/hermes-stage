# Hermes Stage

Hermes Stage is a terminal-based, multi-profile bot room for Hermes Agent. Running
`hermes stage` opens one shared transcript in a **plugin-owned hosted room**: the
`STAGE` view shows the full room, while each profile tab is a lens over the same
conversation. A profile lens shows user messages aimed at that profile, that
profile's replies, and peer messages that cite it; a bare `STAGE` message stays in
`STAGE`.

The room is owned by the plugin. It does not use the gateway's `groups.*` room,
so the gateway's six-member roster cap does not apply, and there is no sharding.
One host-scoped gateway connection serves every profile the gateway serves; the
plugin creates a member session with `session.create {profile}`, submits turns
with `prompt.submit {profile}`, and reads replies with `session.resume {profile}`.
The room log, rounds, budget, presence, and approvals live in the plugin.

Messages are public room messages. Address one profile with `@name`; there is no
broadcast address. A member reply that names another member is shown in a profile
lens with a gray `<sender> → <recipient>` marker; the body stays visible by default,
and `HERMES_STAGE_PEER_BODIES=0` hides it. `STAGE` always keeps the full body. The
marker is left-aligned and renders without an empty speaker header when hidden. The
room log still stores the reply body.

## What it gives you

- One plugin-owned room for any roster size instead of one session per profile.
- Profile tabs that act as display lenses over the same transcript.
- Member sessions created per profile on demand, titled `Group: <room>`, hidden
  from the session picker.
- Local transcript persistence across Stage restarts.
- Approvals surfaced as in-room cards and answered with `approval.respond`.
- Sleep/awake presence: the default profile is awake; other members start dim and
  wake on focus, mention, a member turn, or a due cron job, then sleep again after
  the cron hold when idle.
- The profile feed: public Bot Chat speech, cron reports, and background-process /
  delegation notifications mirrored from each profile's `state.db`.
- A focused status board for each profile, fed by the plugin driver's member
  activity, with the model and the brain's `cap n/n serial` label from a
  profile-scoped broker (no credential enters Stage). Only the primary/default row
  carries the launch-skin icon; non-default rows start with the bare profile name.
- Rounds and a reply budget that scales with the seated roster.
- Live turn feedback: reasoning, tool calls and their output stream into the
  member's bubble as the gateway emits them, ending with the settled reply.
- `/stop` interrupts active member sessions; `/continue` clears a bounded pause.
- Failures are surfaced as notices instead of silently swallowed.
- A configurable roster of Hermes profiles.

## Requirements

- Hermes Agent whose gateway serves the profiles in the roster. Stage mints a
  host-scoped ticket through the documented `hermes gateway attach` and
  `hermes gateway tickets` CLI; no `groups.*` methods are required.
- A gateway that serves all roster profiles (the normal multiplex gateway).
- **Node 22.5+** on `PATH` (Node 26 tested).
- The `hermes` CLI on `PATH` (or point `HERMES_STAGE_HERMES_BIN` at it):
  `stage/host-grant.py` mints the ticket through it.
- The Stage dependencies `ink`, `react`, and `string-width` installed once with npm.
- Each non-default profile must be served by that gateway.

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

- Type a message and press **Enter**. Stage sends it into the plugin room.
- A bare message in `STAGE` triggers all members when nobody is mentioned.
- A bare message in a profile lens prefixes that member's `@handle`, so only that
  member is routed and the message appears in that profile's lens, not the other
  profile tabs.
- A bare message in `STAGE` stays in `STAGE`; it is not duplicated into every
  profile lens.
- `@name` routes the message through the plugin room's member handles. Display names
  are normalized to profile handles before sending. There is no broadcast address.
- **Tab / Shift+Tab** cycles profile lenses.
- **Esc** returns to the `STAGE` room.
- **Shift+Arrow** changes the focused profile.
- **`@focus`** opens the profile picker.
- **PgUp / PgDn** and the mouse wheel scroll the transcript.
- **`/stop`** interrupts the room's active member sessions.
- **`/continue`** clears a bounded pause.

Approval cards use number keys, Up/Down plus Enter, or Esc to deny. Existing
`a` / `d` shortcuts remain available.

## Polling and streaming

The plugin room pushes newly appended events to the UI immediately; the UI keeps a
slow 15 s poll only as a backstop. Member turns stream into their bubble as the
gateway emits them: a dim `💭` reasoning line, the `🔧` tool card, then the final
reply. Each frame is bound by its `admission_id`, so a reply to one queued prompt
cannot be attributed to another member turn on the same profile session. A member
that passes renders a visible `(pass)` marker instead of vanishing; a tool-only
turn keeps its bubble.

The default turn deadline is 30 minutes and can be changed with
`HERMES_STAGE_TURN_TIMEOUT_MS`; on timeout the member session is interrupted and
the room reports the configured duration.

## Discussion limits

The plugin owns the discussion policy. It runs up to three rounds and uses a
message budget of `max(10, members × 3)`, so a full round of the seated roster fits.
There is no gateway `hosted_rooms` configuration and no six-member roster cap.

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

Current release: **0.69.0**

## License

MIT. See [LICENSE](LICENSE).
