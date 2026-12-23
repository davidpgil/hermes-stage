# Hermes Stage

Hermes Stage puts several Hermes profiles in one shared terminal room. The room
belongs to the plugin, not to the gateway's `groups.*` room, so the roster is not
limited to six members and no sharding is needed.

Every profile is its own thread. A mention edge (a message naming a profile
outside the thread, or a member reply citing a peer) pulls profiles into the
owner's thread as a group of up to 4 that shares one transcript; a quiet group
archives and its members return to their own threads. The rail lists the
threads by recency: the thread with the most recent ping or notification sorts
to the top, and inside a group the newest member sorts to the top of the group.
A group renders a one-row `group · N` header with its member buttons joined in
one box; solo profile buttons touch vertically. A profile lens shows the user
messages addressed to that profile and that profile's own replies, not another
profile's exchange. Mention one or more profiles with `@name` anywhere in the
message; every resolved mention receives it, and the last speaker is not added.
A user bubble appears in each lens it addresses and in the thread view, never in
unrelated lenses. Switching threads reuses the open gateway connection, so a
switch does not mint a new ticket.

Published screenshots pixelate private room content and profile labels. The
Stage chrome, STAGE button, and date rail remain visible.

![Hermes Stage title screen with the HERMES STAGE wordmark, HOW TO USE box, and PRESS SPACE TO BEGIN prompt](docs/images/hermes-stage-title.png)

The title screen paints immediately. While the gateway connects it shows
`CONNECTING…`; when the room is online it shows `PRESS SPACE TO BEGIN`. Space
during connect enters the room as soon as it is ready.

The plugin opens one host-scoped gateway connection. For each profile it creates
a member session with `session.create {profile}`, submits turns with
`prompt.submit {profile}`, and reads the settled turn with
`session.resume {profile}`. The room log, rounds, message budget, presence, and
approvals stay in the plugin.

Messages are public. Address every profile you want to message with `@name`;
there is no broadcast address. A member reply that mentions another member still
shows its full body in the sender's profile lens; the mention only pulls the
named peer into the next round. `STAGE` shows the same body. A local bot-to-bot
DM appears as a dim `<sender> messages <recipient>` row instead of a background
command and reply body.

## What you get

- One shared transcript for the whole roster, with a filtered lens for each profile.
- Bounded room-dialogue catch-up for each member, with a persisted dialogue recap
  so the first prompt after a relaunch carries the restored room context. When the
  32K prompt cap is reached, the newest entries are kept and older entries are
  marked truncated.
- Per-profile member sessions created on demand, hidden from the session picker.
- Full local transcript history across restarts. The log is not cut at 400
  bubbles; saved text, parts, and paste bodies are bounded, and the state file is
  budgeted at 64 MB.
- The transcript stays clipped above the composer and data row, including while
  a streaming reply paints in place.
- Large pastes that collapse into chips instead of filling the composer.
- Per-bubble copy, a clickable timeline, and a draggable scrollbar.
- In-room approval cards, cron wake, and a profile feed for public speech and
  background notices. The feed is active-profile bounded; opening a profile lens
  polls that profile immediately instead of waiting for the next interval.
- A focused data row with model, context, cache, latency, token rate, queue, and
  capacity.
- A per-profile `/` command menu, `/queue`, `/statusbar`, `/stop`, and
  `/continue`.
- Keyboard and mouse control in the same terminal frame.

## Budgets and where work lives

A member turn injects a static header (room handles, capped at eight), a folded
state head, and the addressed delta since that member's cursor. Older history is
a tool call (`read_room`, `search_room`, `room_state`). The board is Kanban
(`tenant = thread id`); the room transcript is conversation, not task state.

| Need | Where it lives |
| --- | --- |
| Durable work, leases, workers | Hermes Kanban |
| Short in-turn reasoning | `delegate_task` |
| Standing identity | Hermes profile |
| Human-facing talk | Stage room |

Two failure modes to watch: a member that never calls `read_room` will only see
its addressed delta, and a room that never folds will grow the state head until
the cap trims it.

## Requirements

- Hermes Agent **v1.0.4 or later** with a gateway that serves the roster profiles.
  Stage mints a host-scoped ticket through the documented `hermes gateway attach`
  and `hermes gateway tickets` CLI. `groups.*` methods are not required.
- **Node 22.5+** on `PATH`. Node 26 is tested.
- The `hermes` CLI on `PATH`, or `HERMES_STAGE_HERMES_BIN` pointing at it.
- `ink`, `react`, `string-width`, and `wrap-ansi` installed once with npm.
- Every non-default profile must be served by the same gateway.

## Install

From a local checkout:

```sh
cd ~/.hermes/plugins/hermes-stage/stage
npm install --no-audit --no-fund
cd ~/.hermes/plugins/hermes-stage
hermes plugins enable hermes-stage
```

From the catalog:

```sh
hermes plugins install hermes-stage
cd ~/.hermes/plugins/hermes-stage/stage
npm install --no-audit --no-fund
hermes plugins enable hermes-stage
```

## Quick start

```sh
hermes-stage --profile default
```

That PATH symlink skips the Hermes CLI plugin loader. Do not use `hermes stage`
on plugin-host installs: the CLI still pays a full plugin-discovery pass and
then reports that `stage` is not a command.

The launcher skips only the CLI-side plugin loader and command registration.
Profile plugins still load in the gateway. Use `--profile <name>` for a named
profile, or omit it to use the current `HERMES_STAGE_HOME`/`HERMES_HOME`.

The launcher forwards `NODE_ENV` to the Ink host. Set it to `production` to
load the production React build:

```sh
NODE_ENV=production hermes-stage --profile default
```

The default profile is always first. Other profiles come from `profiles.list`;
no profile names are hardcoded.

The boot card shows an MIT-licensed ASCII galaxy above the `HERMES-STAGE`
wordmark, then a `HOW TO USE` box capped to the logotype width: 4 columns when
they fit inside it, else 3, then 2 truncated columns, then 1. When the
block-letter logotype fits, the galaxy is stretched to the logotype width so
the two share one column; the title screen centres that column (galaxy,
logotype, help box, and `PRESS SPACE TO BEGIN`) in the full terminal width.
Narrow terminals keep the native galaxy width, cropped when needed, centred
with the text fallback. The galaxy frame is the `galaxy` piece by @bas3line at
ascii.rest.

To limit or order the roster:

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes-stage
```

Use `HERMES_STAGE_PROFILES=all` for the full roster.

## Using the room

- Type a message and press **Enter**. It goes into the plugin room.
- A bare message in `STAGE` goes to the member who spoke last; before anyone has
  spoken, it goes to the default profile.
- A bare message in a profile lens is prefixed with that member's `@handle`, so
  only that member is routed.
- A user bubble appears in the lens of every profile it was addressed to and in
  `STAGE`; unrelated profile lenses stay empty.
- When a message routes to a member, that member's bubble appears immediately
  with an animated dots placeholder; session startup and model latency happen
  inside that bubble.
- Mention one or more profiles with `@name` anywhere in the message; every
  resolved mention receives it and the last speaker is not added. Display names
  are normalized to profile handles before sending. There is no broadcast
  address.
- **Tab / Shift+Tab** cycles and activates profile lenses.
- **Up/Down/Left/Right** move the rail cursor without changing the active lens or
  clearing unread. **Enter** on an empty composer activates the highlighted
  profile.
- Unread markers persist across a Stage restart until you open that profile's
  lens.
- **Click** a rail button to activate it. Sleeping profiles keep the dim
  empty-circle button; selecting one shows its history without waking it. Use
  `@name`, `@focus`, or a cron wake to wake it.
- **Esc** returns to `STAGE`. **Shift+Arrow** changes the focused profile.
  **`@focus`** opens the profile picker.
- **PgUp / PgDn** scroll the transcript by half a viewport, matching stock
  Hermes. The mouse wheel moves three rows per event at rest by default,
  accelerates on sustained native wheels, uses an xterm.js decay curve, and
  drops to one row per frame when a modifier is held. Set
  `HERMES_STAGE_SCROLL_SPEED` to change the base; over the rail the wheel scrolls
  profiles, and over the STAGE timeline it scrolls the timeline window.
- **Enter** sends. **Ctrl+J**, **Alt+Enter**, or a trailing backslash plus
  **Enter** inserts a newline.
- Each dialogue bubble's `⧉` icon copies its text. The STAGE scrollbar is
  clickable and draggable; timeline date rows jump to their time. A successful
  copy briefly turns the `⧉` icon into a checked `☑` box, then restores it; no
  success notice row is shown.
- **`/`** opens the active profile's command menu. It lists gateway commands,
  plugin rows such as `/queue` and `/statusbar`, the client-run rows (`/paste`,
  `/image`), and that profile's skills. A skill row loads through the gateway
  as a single-member turn.
- **`/paste`** attaches the host clipboard image to the focused profile's next
  turn. **`/image <path>`** attaches a local image file the same way. A queued
  image shows a badge above the composer and is sent with that profile's next
  message. Both run from a profile lens. **`/copy [N]`** copies the profile's
  most recent reply (or the Nth most recent) to the clipboard.
- **`/queue <prompt>`** submits the prompt as the next turn, behind a live turn.
  Queue list, edit, remove, move, and clear stay in the profile chat.
- **`/statusbar [on|off|top|bottom]`** toggles or moves the data row.
  **`/quit`** exits.
- **`/stop`** cancels the discussion and interrupts active member sessions. In a
  profile lens it interrupts only that profile. **`/continue`** resumes a bounded
  discussion with a fresh budget.
- **Ctrl+C** clears a non-empty draft. With an empty composer it interrupts the
  busy profile in the current lens, or exits when no profile turn is live.
- Sending text in a profile lens while that profile is responding redirects the
  live turn with the correction.
- **`@diff`, `@staged`, `@file:`, `@folder:`, `@git:`, `@url:`, and `@session:`**
  are passed to the profile turn unchanged.

## Large pastes

A paste of five or more lines, or 2000 or more characters, becomes a
`[[ … N lines … ]]` chip. The full body is still sent to the model, up to the
room prompt cap of 32K total and 8K per message. A larger body is truncated with
an explicit marker. **Ctrl+P** expands the chip or folds the edited text back
into a chip. Persisted paste bodies, transcript text, and transcript parts are
bounded.

Pasted content is not routed as a slash command or mention. Routing uses the
visible draft, so a pasted `/foo` or `@name` does not execute a command or wake a
profile.

## Sleep and wake

The default profile is awake. Other members start asleep and wake on a mention,
a member turn, `@focus`, or a due cron job. A cron-woken profile stays awake while
its job is outstanding and through a short report grace. Focused, busy, and
approval-holding profiles also stay awake. Sleeping is a UI state: the gateway
and cron jobs still run for a sleeping profile. Sleeping keeps the rail button in the dim empty-circle state and keeps every
transcript bubble, so a profile lens and `STAGE` still show that profile's
history; selecting a sleeping lens does not wake the profile.

## Approvals

Approval cards appear only in the lens of the member that owns the approval. Use
number keys, Up/Down plus Enter, Esc to deny, or the clickable choices. A green
`!` on a rail button marks a pending approval. Answers use the canonical
`approval.respond` fields: `session_id`, `execution_generation`, `prompt_id`, and
`choice`.

## Startup and recovery

The title screen paints first, while the gateway connects. The hint reads
`CONNECTING…` until the room is online, then `PRESS SPACE TO BEGIN`. Space
during connect is queued and enters the room as soon as it is ready.

A reconnect after the title is dismissed shows a short spinner instead of
redrawing the galaxy:

```text
⠋ Starting room (1/3): minting the gateway ticket. 4s
```

The steps are `(1/3)` minting the gateway ticket, `(2/3)` connecting to the
gateway, and `(3/3)` seating the profiles.

The gateway dial target is cached per profile home in the Stage state directory.
Later launches and reconnects mint only the host-scoped ticket. On a gateway
restart, Stage reuses the saved dial target and falls back to the full attach
path only when that dial does not open. The first launch starts
`stage/ticket-broker.py`, which keeps one `hermes gateway tickets --serve` child
and serves later launches over an owner-only Unix socket. It exits after an hour
without requests and never logs or writes tickets.

If the terminal prints `hermes: completing source-update dependencies…` before
the frame, that is Hermes' package system syncing dependencies, not Stage. Run
`hermes pm install` once to commit that generation.

Stage disables mouse tracking on normal exit, Ctrl+C, signals, uncaught errors,
and unhandled rejections. If a native crash leaves the shell echoing mouse
sequences, restore it with:

```sh
printf '\033[?1006l\033[?1002l\033[?1000l'
```

## Discussion limits

The plugin runs up to three rounds and uses a budget of
`max(10, members × 3)`. There is no gateway `hosted_rooms` setting and no
six-member cap. A full round of the seated roster fits the budget.

## Rooms, the swarm, and budgets

The room is deliberation; the Kanban board is execution truth. A room-tagged
card carries `tenant = <room id>` (the default room is `stage`). The coordinator
profile reads the board with the `board_state` tool and creates and links cards
with the native `kanban_*` tools; the plugin never creates cards from a bare
mention and never writes the board. The bundled `stage-protocol` skill carries
the coordinator brief and the worker rule: one short summary plus artifact
paths, never the room transcript.

Per member turn the injected context is bounded: a static header (about 600
tokens), the folded room state head (about 2,000 tokens), and the addressed
delta since the cursor (about 2,000 tokens). Older history is a tool call
(`read_room`, `search_room`, `room_state`, `board_state`). The room's own
backpressure is a per-profile wake rate limit and a rolling hourly token budget;
a turn over either is deferred with `turn.deferred` and does not advance the
cursor. Idle member sessions are evicted past the idle TTL and over the session
cap; the cursor and summary head survive, so the next turn re-creates the
session and still receives the dialogue since the cursor.

| Need | Where it lives |
| --- | --- |
| Durable task, lease, dependency, assignment, worker process | Kanban board (gateway dispatcher) |
| Durable specialisation: SOUL, skills, memory, credentials, model | Hermes profile |
| Conversational coordination and the human-facing transcript | Stage room (plugin) |
| Scheduled or periodic work | Hermes cron |
| Large outputs | Files in the task workspace, passed by path |
| Room membership, transcripts, cursors, summary head | `plugin_db("hermes-stage")` and the room state files |

Two failure modes to watch:

- A member that never reads the room. Its prompt carries only the header, the
  state head, and the dialogue addressed to it; if it does not call `read_room`
  or `board_state`, it works from that bounded view. The protocol skill tells it
  when to read.
- A room that grows without summaries. A long room without folds keeps a large
  delta; the summary chain folds at round boundaries and caps the head at about
  2,000 tokens. A room that outgrows its budget is a sign the work should move
  to cards.

Launcher flags: `hermes-stage --prompt-size` shows the per-turn prompt-size
panel and writes the prompt ledger log; `hermes-stage --board` shows the
room-tagged board panel (read-only). In the composer, `/stage rooms` lists the
registry rooms and `/stage compact` folds the room state head now.

## Limitations

- Approval cards use the canonical `approval.respond` contract and are covered
  by unit tests; the card path is tested but unverified with a live approval turn
  in the 1.0 release.
- The local transcript and the bounded dialogue recap are the 1.0 persistence
  boundary. Hidden gateway member sessions are created new on relaunch; gateway
  session continuity, tool state, and prior reasoning are not resumed.
- The profile feed is narrow: only public Bot Chat speech, cron reports, and
  background or delegation notices are mirrored. Other sessions, subagents, and
  dispatcher workers do not reach the room; the board mirror shows only
  room-tagged cards (`tenant = room id`).
- Capacity and slot counts are display-only. The gateway owns admission.
- Nothing pushes outside the terminal. Cron wake is presence only, and an
  unanswered approval card closes on timeout.
- Room dialogue is public by design. User messages and member replies enter other
  members' catch-up prompts; machine rows, peer-DM bodies, background-process
  output, cron output, approval rows, command output, and review summaries never
  do. The 64 MB state budget counts UTF-8 bytes, including the dialogue recap and
  member cursors.

## Documentation

- [Documentation home](docs/index.md)
- [Getting started](docs/getting-started.md)
- [Using Stage](docs/using-stage.md)
- [Configuration](docs/configuration.md)
- [Architecture](docs/architecture.md)
- [Native surfaces](docs/native-surfaces.md)
- [Development](docs/development.md)
- [Security and disclosures](docs/security.md)
- [Changelog](CHANGELOG.md)

## Version

Current release: **1.21.14**

## License

MIT. See [LICENSE](LICENSE).
