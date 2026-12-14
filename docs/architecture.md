# Architecture

Hermes Stage is a terminal client over Hermes' local canonical gateway. It owns a
plugin-side hosted room: one shared event log, one room driver, and one host-scoped
gateway connection. It does not use the gateway's `groups.*` room, so the roster is
not capped at six and no sharding is needed.

## Main components

- **Fast launcher** — `scripts/hermes-stage` resolves the profile home, install
  root, Stage environment, and Node path, then execs the Ink host directly. It
  skips the Hermes CLI plugin loader but does not disable profile plugins; the
  gateway still loads them for member turns and serves `commands.catalog` and
  `slash.exec`.
- **Module split** — `entry.mjs` is the bootstrap and test re-export surface.
  `stage-config.mjs` holds environment and path constants, `gateway-client.mjs`
  the gateway grant cache and WebSocket client, `stage-model.mjs` the room model,
  `stage-chrome.mjs` the boot chrome, `hosted-room.mjs` the hosted-room hook, and
  `stage-app.mjs` the Stage component. `plugin-room.mjs` delegates its event log
  to `room-event-store.mjs`, its round loop to `discussion-scheduler.mjs`, and its
  member turns to `turn-runner.mjs`; `room-protocol.mjs` holds the shared
  constants and protocol helpers.
- **Host-scoped gateway connection** — one authenticated WebSocket connection to
  the gateway, minted by the plugin's `host-grant.py` through the documented
  `hermes gateway attach` / `hermes gateway tickets` CLI. The helper imports no
  Hermes internals, so it survives releases that move core modules.
  A host-scoped ticket serves every profile the gateway serves.
- **Plugin room driver** — `PluginRoom` owns the room log, sequence, roster,
  rounds, message budget, member activity, and approvals. The log is local; the UI
  persists the visible transcript in `state/hermes-stage-room.json`.
- **Member sessions** — the driver creates a session per profile on demand with
  `session.create {profile}`, submits prompts with `prompt.submit {profile}`, and
  reads the completed turn with `session.resume {profile}`. Sessions are titled
  `Group: <room>` and hidden from the session picker.
- **Shared transcript** — the plugin notifies Stage on every appended event; the UI
  applies it immediately and keeps a slow 15 s poll as a backstop.
- **Self-improvement review** — the gateway publishes `review.summary` with
  `session_id` and a formatted `payload.text` (`💾 Self-improvement review: …`).
  The plugin maps the session to its member and appends a dim machine row tagged
  `review`; the profile lens keeps it when the summary belongs to that profile.
  A global `skills.changed` signal bumps a catalog revision and refreshes an open
  profile skill menu without adding a transcript line.
- **Busy controls** — a submit in a profile lens while that profile's turn is live
  calls `session.redirect` with the turn's `execution_generation`, logs the user's
  correction, and lets the same turn resume. A rejected redirect is retried as a
  new prompt only when the gateway reports `delivered: false`. Ctrl+C clears a draft,
  interrupts a busy profile, or exits; Ink's `exitOnCtrlC` is disabled so Stage
  owns that chord. `/stop` in a profile lens interrupts only that profile and seals
  its partial reply with `*[interrupted]*`.
- **Profile lenses** — rail buttons render a filtered view of the same plugin
  room log: user messages aimed at the profile and that profile's own replies.
  Messages between other profiles are excluded. A bare `STAGE` message remains in
  `STAGE`. The left rail is projected at render time into last-speech order (the
  most recent speaker is topmost) while the frozen room roster order is unchanged.
  The active button paints its whole three-row frame with `#262626` and a gold
  border; inactive buttons and the rail column leave the background unset so they
  match the transcript surface. Buttons touch, so the pitch is three rows. `STAGE` is a room button at
  full width. Profile buttons are indented and narrower, with the right edges
  aligned, so a later room kind can use the same full-width treatment. Three
  columns of padding separate the rail from the transcript on a normal terminal.
  The status glyph is at the far left of each button, and the
  colored avatar follows it.
- **Discussion policy** — the plugin schedules responders (a named mention, or all
  members for a bare `STAGE` message), runs up to three rounds, and uses
  `max(10, members × 3)` messages per discussion.
- **Data row** — fed by `session.info` and `session.usage` frames captured into
  `PluginRoom.runtime_by_profile`: model and reasoning effort, context usage,
  latency, token rate, cache hit, compressions, subagents, totals, capacity,
  credit spend, thinking, active tool, queued state, and focus. The plugin
  refreshes the focused profile on the status interval; it does not read every
  profile every tick. The row is width-budgeted and `/statusbar
  [on|off|top|bottom]` controls its placement.
- **Peer sends** — `message.member` carries `peer_targets` / `peer_names` for a reply
  that cites other members. That reply still pulls the peers into the next round, but
  its own profile lens renders a dim `💭 messaged <peers>` thought summary instead of
  the relay body; `STAGE` keeps the full relayed message. The name resolver trims
  trailing `:`/`.` so a mid-sentence mention routes. The summary is a render-time
  projection (`displayBubble`); the room log still stores the reply body.
- **Bot-to-bot DM feed** — a local `message_agent` delivery records a
  `process_complete` row in the sender's Bot Chat. The profile feed recognizes the
  `bots/dm_delivery.py --run-delivery` command, resolves the recipient, and emits a
  dim ambient `<sender> messages <recipient>` row. The command and private reply
  are withheld; ordinary background-process notices keep their existing rendering.
- **Approvals** — each member poll reads `session.resume`, whose `prompts` table
  carries `prompt_id` and `execution_generation`; the card answers with the
  canonical `approval.respond` key set (`session_id`, `execution_generation`,
  `prompt_id`, `choice`) plus the optional `profile` routing field. The generation is coerced with `Number(...)`, so a
  numeric string is accepted and a missing or non-numeric value is refused. The
  approval selection is ref-backed, and arrow sequences in the same input read
  are counted before Enter, so a chunked Down+Enter selects the highlighted
  choice. Cards are filtered to the active profile lens, so one member's card
  never overlays another profile. The card command wraps and the choices are
  clickable. After
  a successful answer the hosted hook removes the card optimistically and flashes
  a short notice; the next poll confirms the same state. `approval.pending` is
  not needed for the generation-bound wait.
- **Stop / continue** — `/stop` cancels the discussion and interrupts active
  sessions; `/continue` resumes a bounded discussion with a fresh budget.
- **Screen-budgeted dialogs** — approval and profile-picker rows are deducted from
  the transcript viewport. The approval command wraps to the available card width;
  the picker scrolls. An approval card is centered vertically: its visible box
  starts at `floor((rows - cardRows) / 2)`, the viewport above absorbs the freed
  rows, and a spacer below keeps the composer and rail chrome at the bottom.
  When the terminal cannot fit that split, the card falls back to the
  bottom-of-transcript layout.
- **Profile-scoped commands** — a rail button's `/` menu calls the gateway's
  `commands.catalog` with that profile and renders executable registry commands,
  plugin quick rows, and skill entries. On submit, Stage calls `slash.exec` for
  the member's hidden session; a skill expands into a user payload submitted
  through `prompt.submit`, while a registry command output renders as a
  command-tagged machine row. The skill turn is single-member and does not start
  peer rounds.

## Event flow

Stage sends user text into the plugin room. The room driver appends the user event,
plans responders, and drives member turns one at a time through the gateway session
RPCs. It appends `turn.started`, `message.member`, `turn.settled`, and
`room.activity` events to the local log. A subscriber in the UI is notified on each
append, so the transcript updates immediately; the 15 s poll is only a backstop. A
member that cannot be started surfaces a `member.unavailable` machine notice
instead of silence.

## Rendering model

Stage uses Ink with a fixed transcript viewport and incremental repainting. The
left rail buttons are not separate sessions; they are lens views over the shared
room state. The rail has a cursor distinct from the active lens: arrow keys move
the cursor highlight only, Enter activates it (on an empty composer), Tab/Shift+Tab
activates directly, and a click activates a rail button through absolute
`measureElement` hit-testing. Moving the cursor therefore does not clear unread
counts or reload the transcript. The data row shows the focused member's runtime
and usage. Click targets are three-row buttons that touch; every button row
selects its profile, and the scroll-marker rows do not. The mouse wheel scrolls
the rail window when the pointer is over it; arrow keys move the cursor and
auto-scroll the window.

Bubbles are directional: the user's own bubbles and a peer-initiating bot bubble sit
left; ordinary bot replies sit right; ambient machine notices render as a full-width
centred row with no frame or speaker label. Completed bubbles always render their
full frame; there is no collapse/expand toggle. Completed and in-progress dialogue
bubbles share one `at`-epoch order; a streaming reply keeps its turn timestamp
instead of being pinned below newer completed bubbles. Bubble headers carry the local
`YYYY-MM-DD HH:MM` stamp; ambient machine rows carry it on their tag line. The
`STAGE` rail button is clickable.

Terminal mouse tracking is always on so rail buttons and approval choices are
clickable. Native terminal drag selection
is therefore not available. Per-bubble `⧉` copy is implemented; arbitrary
app-level text selection is not.

## Performance

- Completed bubbles are memoized; event notifications replace only the changed
  status/bubbles, not the whole log.
- The in-memory room log is capped at 400 bubbles, matching the persisted state.
  State writes are debounced to 1 s instead of 250 ms, so streaming frames do not
  serialize the full transcript on every delta.
- Gateway event bursts are batched into one poll per ~60 ms; the 15 s poll remains
  the backstop. A presence wake is a no-op when the member is already awake, so
  streaming frames do not rebuild the roster/status maps repeatedly.
- The dead legacy `useRoom` implementation (about 1,500 lines) was removed; the
  hosted room is the only active path.
- The transcript is windowed to the visible tail (viewport plus scroll offset,
  capped at eight screens). A peer-summary machine row is budgeted as an ambient
  row instead.
- The animation tick runs on a 1 s interval. Streamed turn frames
  (`reasoning.delta`, `message.delta`, `tool.*`) are pushed event-driven as they
  arrive, not on the tick.
- The gateway dial target (url, protocol, ticket prefix) is cached per profile home
  in `hermes-stage-grants.json`; the gateway `instance_id` validates it, so later
  launches and reconnects mint only the host-scoped ticket.
- A warm ticket broker (`stage/ticket-broker.py`) holds one
  `hermes gateway tickets --serve` child for the profile home. `host-grant.py`
  prefers the broker's owner-only Unix socket and falls back to the documented
  CLI. On a warm broker, a launch's ticket step is milliseconds rather than a
  new CLI plugin-loader pass; the broker exits after an hour of idle time.
- The transcript height budget uses the same `wrap-ansi` rule Ink applies
  (`trim: false`, `hard: true`), counts ambient metadata rows, and accounts for
  the reasoning prefix and padding. The virtual window and scrollbar therefore
  match the rendered frame and do not clip the bottom bubble.
- The composer is laid out by `layoutComposer`: it wraps the draft, includes the
  prompt on the first row, and windows at most eight rows around the cursor. The
  composer's visible row count is part of the fixed-chrome budget, so growing a
  draft shrinks the transcript viewport instead of pushing chrome off-screen.
- Member turns are driven sequentially and read via `session.resume`; the roster
  size is not capped by the gateway.

## Limitations

- Boot progress covers Stage's own startup (ticket, socket, roster). A dependency
  sync that runs before the plugin is dispatched belongs to Hermes' package system,
  not Stage.
- The plugin drives each member turn with `prompt.submit` and reads the settled
  turn with `session.resume`. Live frames (`message.start`, `reasoning.delta`,
  `message.delta`, `tool.start`, `tool.complete`, `message.complete`) stream into
  one turn bubble and are bound by `admission_id`; `session.resume` remains the
  authority for the final turn and for approval prompts.
- A pass, or an empty reply with no tool activity, renders a visible `(pass)`
  marker instead of dropping the turn.
- The default turn deadline is 30 minutes (`HERMES_STAGE_TURN_TIMEOUT_MS`); a
  timeout interrupts the member session and reports the configured duration.
- Member sessions are per-profile execution contexts by design. A single shared
  session across profiles is not supported.
- Every roster profile must be served by the gateway; the plugin mints one
  host-scoped ticket and creates member sessions with `session.create {profile}`.
- Cron jobs, public profile speech, and background-process / delegation
  notifications are mirrored plugin-side from each profile's `state.db`; they do
  not live in the plugin room log. Feed polling is bounded to active profiles
  (default, focused, visible in the rail, awake); a sleeping profile outside the
  window is opened on first activation, and its latest public row is loaded then.
  Cron wake scans every roster profile, so a sleeping profile wakes when its job
  enters the lead window; the gateway still runs the job.
- The data row shows context, latency and token rate from the gateway's session
  usage frames; the plugin driver refreshes the focused profile on the status
  interval.
- The plugin room roster has no gateway cap and uses no sharding. Its message
  budget scales with the roster (`max(10, members × 3)`).

See also: [Development](development.md), [Security and disclosures](security.md).
