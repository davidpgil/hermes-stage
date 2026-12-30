# Architecture

Hermes Stage is a terminal client over the local Hermes gateway. It owns a
plugin-side hosted room with one shared event log, one room driver, and one
host-scoped gateway connection. It does not use the gateway's `groups.*` room, so
the roster has no six-member cap and needs no sharding.

## Main parts

The fast launcher, `scripts/hermes-stage`, resolves the profile home, install
root, Stage environment, and Node path, then runs the Ink host directly. It skips
the Hermes CLI plugin loader but does not disable profile plugins. The gateway
still loads them for member turns and serves `commands.catalog` and `slash.exec`.
The launcher forwards `NODE_ENV` to the Ink host, so `NODE_ENV=production` selects the
production React build.

`entry.mjs` is the bootstrap and test re-export surface. `stage-config.mjs` holds
environment and path constants. `gateway-client.mjs` holds the grant cache and
WebSocket client. `stage-model.mjs` holds the room model. `stage-chrome.mjs` holds
the boot banner and frame; the title screen centres the galaxy, logotype, help
box, and `PRESS SPACE TO BEGIN` in the full terminal width. `hosted-room.mjs` is
the hosted-room hook, and `stage-app.mjs` is the Stage component.

`plugin-room.mjs` delegates its event log to `room-event-store.mjs`, its round
loop to `discussion-scheduler.mjs`, and its member turns to `turn-runner.mjs`.
`room-dialogue.mjs` holds the persistent per-member dialogue cursor log and
prompt-recap helpers. `room-protocol.mjs` holds shared constants and protocol
helpers. `profile-settings.mjs` normalizes the per-profile `config.get` replies
and the `gateway.ready` skin payload; `profile-capacity.mjs` wraps the
profile-scoped capacity broker with a bounded pool and a short cache.

Stage opens one authenticated WebSocket connection. `host-grant.py` mints the
host-scoped ticket through the documented `hermes gateway attach` and
`hermes gateway tickets` CLI. The helper imports no Hermes internals, so it
survives releases that move core modules. One host-scoped ticket serves every
profile the gateway serves.

`PluginRoom` owns the room log, sequence, roster, rounds, message budget, member
activity, and approvals. The log is local. The UI persists the visible transcript,
the bounded dialogue recap, and the member cursors in
`state/hermes-stage-room.json`; unread markers are a separate global store at
`state/hermes-stage-unread.json`. A profile's unread marker survives relaunch and
thread switches until its thread is opened. The 64 MB budget counts UTF-8 bytes
and reserves the dialogue recap and cursors before trimming bubbles. On relaunch, an interrupted empty member bubble is filled from
the final assistant message in the hidden `Group: <room> · <launch>` session, so
a reply that finished after Stage closed returns to the transcript and the
restored dialogue.

For each profile the driver creates a session with `session.create {profile}`,
submits prompts with `prompt.submit {profile}`, and reads the completed turn with
`session.resume {profile}`. Stage titles sessions `Group: <room> · <launch>` with
a launch-unique suffix and hides them from the session picker. A fresh title per
launch mints sessions under the current config instead of reusing a session with
stale launch credentials.

The plugin notifies Stage on every appended event. Stage applies the event
immediately and keeps a 15 s poll as a backstop.

## Review and catalog signals

The gateway publishes `review.summary` with a session id and a formatted text
payload. The plugin maps the session to its member and appends a dim machine row
tagged `review`. The profile lens keeps the summary when it belongs to that
profile. A global `skills.changed` signal clears the per-profile catalog cache,
bumps a catalog revision, and refreshes an open profile skill menu without
adding a transcript line.

## Kanban mirror and room tools

The room driver mirrors the shared Kanban board read-only. `kanban-mirror.mjs`
polls `task_events` on the default board DB (`<root>/kanban.db`, or
`HERMES_KANBAN_DB` when pinned) and emits one dim machine row per
non-heartbeat event, routed to the assignee's thread and the active thread. The cursor seeds at the latest event id, so a
restart does not replay board history. The plugin never writes the board; card
creation and progress go through the `kanban_*` tools or the `hermes kanban`
CLI. Stage owns no task table, claim, lease, or dispatcher.

The Python plugin host registers `read_room`, `search_room`, `room_state`,
`list_members`, `stage_rooms`, `board_state`, and `stage_comment` (toolset
`hermes-stage`). The
room tools read the caller's thread state file under the active profile home:
the active group thread that holds the profile, else its own `solo-<profile>`
thread (`state/hermes-stage-room-<thread id>.json`; the default room keeps
`state/hermes-stage-room.json`). A profile name that normalizes lossily (spaces
or punctuation) carries an encoded suffix so two profiles never share a thread
file. `read_room` and `search_room` page forward with `next_seq` when a cursor is
supplied. `list_members` lists the install roster on
demand (paged by `query` and `limit`, tombstones excluded); `stage_rooms` lists
or proposes a room in `plugin_db("hermes-stage")` and refuses to resurrect an
archived room; `board_state` reads
room-tagged Kanban cards read-only. Results are bounded and carry an explicit
truncation marker.

## Summary chain

`summary-chain.mjs` folds the dialogue into a round-keyed, appendable state head
(decisions, owners, open questions, file paths, unresolved failures), capped at
about 2,000 tokens (8,000 characters). A fold runs at a round boundary when K
rounds (4) passed since the last fold or M entries (12) accumulated. The Node
room driver owns the head and the trigger; the Python plugin host performs the
model call through the `stage-fold` command (`ctx.register_command` →
`ctx.llm.complete_structured` with a JSON schema). The head rides in the member
prompt as the summary part, between the static header and the volatile delta. A
fold rewrites the head, so folds run at round boundaries and the static header
stays untouched.

## Profile settings and loading

The gateway's `gateway.ready` frame carries the launch profile's resolved skin
and a `profile_skins` map for the other served profiles. Stage keeps that map
and applies a live `skin.changed` frame to the profile it names. Each profile's
`display.show_reasoning` and `display.timestamps` come from the gateway's
`config.get` RPC (`key: full` and `key: reasoning`), fetched in the background
after the room is online. The plugin never reads a profile's config file
or `.env` directly.

Per-profile gateway work is bounded and cached. Session prewarm starts the
default and focused profiles first with at most two creates in flight; focusing
a profile warms its session and slash catalog in the background. The catalog is
cached per profile for 30 minutes and invalidated by `skills.changed`. Capacity
probes run through a bounded pool and are cached for 30 seconds. The focused
profile's catalog is preloaded after boot so opening the command menu is
instant.

## Busy controls

If you submit in a profile lens while that profile's turn is live, Stage calls
`session.redirect` with the turn's `execution_generation`, logs the correction,
and lets the same turn resume. Stage retries a rejected redirect as a new prompt
only when the gateway reports `delivered: false`. Ctrl+C clears a draft,
interrupts a busy profile, or exits. Stage disables Ink's `exitOnCtrlC` so Stage
owns that chord. `/stop` in a profile lens interrupts only that profile and seals
its partial reply with `*[interrupted]*`.

## Lenses and rail

Rail buttons render a filtered view of the same room log: user messages addressed
to that profile and that profile's own replies. A bare `STAGE` message resolves to
the member it reached, and its user bubble is visible only in that member's lens;
a user bubble appears in every lens it was addressed to and in `STAGE`, never in
unrelated lenses. Before anyone has spoken, a bare `STAGE` message resolves to
the default profile. User bubbles without recorded targets (older persisted bare
`STAGE` messages) are attributed to the member who spoke most recently before
them; before anyone has spoken, they appear in every lens. Passes, machine rows,
and mirrored feed bubbles do not count as speech for that attribution.
The lens excludes bot replies from other profiles.

Stage projects the rail at render time. Notified tabs float to the top in
notification time order (newest first), including threads outside the active
room. Clearing a badge does not remove the notification rank, so a click does
not resort the rail. After that, last-speech order applies:
the most recent speaker is topmost. The frozen room roster order does not change. The active
button paints its whole three-row frame with `#262626` and a gold border.
Inactive buttons and the rail column leave the background unset so they match the
transcript surface. Buttons touch, so the pitch is three rows. `STAGE` is a
full-width room button. Profile buttons indent two columns and are narrower, with
aligned right edges. Three columns of padding separate the rail from the
transcript.

The status glyph sits at the far left of each button, before the colored avatar.

A profile with live `delegate_task` children carries the leaf glyph and a one-row
leaf sub-row for each child. `readDelegations` reads the parent profile's
`state.db` `async_delegations` and `resumable_subagents`; `readLeafMessages`
reads the subagent session messages. The leaf is a session, not a profile and
not a board card. The board's `delegate` mark is removed; a delegated Kanban
card is a delegated profile, not a leaf. `readDelegationHistory` keeps the
durable ledger, so completed and failed leaves stay reachable through a
`history · N` sub-row. `readWorkerExecutions` and `readWorkerMessages` expose
the bee-marked profile's worker session reasoning through a `worker · <kind>`
sub-row; the sub-row appears only for a bee-marked profile. `readDelegatedProfiles` maps the board's `task_links` parent assignee
to child cards, and a `↳ delegated · N` sub-row opens a read-only list of those
cards; selecting one opens the per-card panel. A `⏰ cron · N` sub-row opens a
read-only list of the profile's scheduled jobs.
A leaf whose `parent_session_id` matches another leaf's session is indented
under that leaf; nested leaves are rare because `delegation.max_spawn_depth`
defaults to 1. The leaf panel's composer sends a deterministic
`Steer leaf <delegation_id>/<subagent_id>: <text>` message to the parent
profile's Stage session; the parent model must call
`delegate_task(action='steer')`, so the request is indirect and not guaranteed.

With several rooms in the registry, `MultiRoomSidebar` (`stage/rail.mjs`) renders
one tab per room followed by that room's member buttons, top to bottom. The
active room's members come from the live roster (status and unread apply); an
inactive room's members come from the registry and render asleep. Rail cursor keys
are `room:<id>` and `member:<id>:<name>`; `railCursorKeys` and `nextRailCursor`
walk them. Switching rooms re-runs the room driver with the new room's membership
and state file (`roomStatePathFor`), and the prompt ledger and fold request paths
are per room (`roomLedgerPathFor`, `roomFoldPathFor`).

## Discussion policy

The plugin schedules responders: every member named by a resolved `@handle` in the
user message, or the member who spoke last for a bare `STAGE` message (the default
profile only before anyone has spoken). A member reply cites peers only by opening
with a peer's `@handle`. It runs up to
three rounds and uses `max(2, floor(members / 2))` messages per discussion.

## Runtime scaling

Member sessions are created lazily on the first addressed turn per profile and
cached on the room driver (`PluginRoom.sessions`); boot prewarms only the
primary member, so the boot spawn count does not grow with the roster. The
member prompt header lists at most `MAX_ROOM_MEMBERS` handles, so an install
roster of 256 does not tax the injected prefix; the rest of the install is
`list_members` on demand. Dispatched Kanban workers must be named profiles,
never `default` (the gateway owner refuses nested execution). A `pre_tool_call`
hook rewrites `kanban_create` and matching CLI to a named stand-in when the
assignee is `default`: `HERMES_STAGE_WORKER_STANDIN` if set, else the named
profile with the fewest running+ready cards.
The coordinator synthesizes in the Stage session; it is not dispatched as a worker. Idle
sessions are evicted past `HERMES_STAGE_SESSION_IDLE_MS` and the least-recently
used idle sessions are dropped over `HERMES_STAGE_SESSION_CAP`; a session with an
active turn or a pending approval is never evicted. The room cursor and summary
head live on the room, so the next turn re-creates the session and still receives
the dialogue since the cursor.

The plugin's own backpressure is a per-profile wake rate limit
(`HERMES_STAGE_WAKE_RATE_MAX` wakes per `HERMES_STAGE_WAKE_RATE_WINDOW_MS`) and a
rolling hourly token budget per room (`HERMES_STAGE_ROOM_TOKENS_PER_HOUR`). A
turn over either limit is deferred with `turn.deferred` (`wake_rate_limited` or
`token_budget`) before the pending bubble, and the cursor does not advance. The
capacity probe clamps the room's SpeakCap; admission is still the gateway's per-session busy FIFO
and the Kanban board bounds work processes. A room trigger runs only the
addressed set, never the whole membership.

## Swarm orchestration

The room is deliberation; the Kanban board is execution truth. A room-tagged
card carries `tenant = <room id>` (the default room is `stage`). The coordinator
profile (the room registry's `coordinator`, default `default`) gets a static
header hint naming the room and the tenant; it reads the board with the
`board_state` tool and creates and links cards with the native `kanban_*` tools.
The plugin never creates cards from a bare mention and never writes the board.

`board_state` (Python plugin host) reads the shared board DB read-only, filtered
to the room's tenant, bounded to 50 cards, with counts by status, parents, and
the last comment. `stage_comment` (Python plugin host) is the only write path:
it dispatches `kanban_comment` with the card id and body. The plugin itself
never writes the board. The Node mirror (`stage/kanban-mirror.mjs`) filters
`task_events` to the same tenant, so a non-room card never appears in the room.

The bundled `stage-protocol` skill (registered with `ctx.register_skill`, loaded
as `hermes-stage:stage-protocol`) carries the protocol: reply with an answer or
blocker, `[SILENT]` / `NO_REPLY` when you have nothing to add, the coordinator's
card brief (Goal, Context, Constraints, Definition of done, Artifact paths), and
the worker rule (one short summary plus artifact paths, never the room
transcript). Workers are Kanban worker processes spawned by the gateway; the
brief is in the card. Persistent specialists are for standing roles only.

## Threads and groups

Every profile is a thread (`solo-<profile>`). A mention edge pulls profiles into
the owner's thread as a group of up to `GROUP_CAP` (4) that shares one
transcript: a user message naming a profile outside the thread extends the
thread before the message lands, and a member reply citing a peer extends it
when the reply lands. The thread id stays the owner's solo id, so the shared
transcript, the per-thread state file, and the board tenant do not change.

The group registry reuses the plugin store (`rooms` kind `group`, status
`active`/`archived`, `updated_at`). The Node driver reads it read-only and
writes the thread row through `stage/group-registry.py` (the `HERMES_STAGE_PY`
helper pattern). `PluginRoom.addMember` / `removeMember` change the running
thread's membership; a joining member starts at the current sequence, so the
summary head carries the folded state. A group quiet for
`HERMES_STAGE_GROUP_QUIET_MS` (default 10 min) is archived and its joined
members return to their own threads. `ThreadSidebar` renders the rail: solo profile buttons touching vertically, and
for a group thread a one-row `group · N` header followed by its member buttons
joined in one box. `orderThreadsByRecency` sorts the rail by notification arrival (notified threads first, then last speech) across all threads, using each thread's notification rank and last speech time, and sorts a group's members the same way. The notification rank is seeded from persisted unread counts at launch and is not cleared by opening a thread, so a click does not resort the rail. `ThreadSidebar` scrolls to the first unread block, so an orb cannot be hidden below the active thread's sub rows, and the startup selection calls `switchRoom` with `clearUnread: false` because selecting the top thread at launch is not a read. `statusActivity` gives the unread orb precedence over `not-ready` and `connecting`, matching the rail. The hook keeps one gateway connection across thread
switches: a switch rebuilds only the room driver, so it never mints a new
ticket. A thread switch also starts a background poller for the detached thread,
so an in-flight member turn keeps running and its reply is projected into that
thread's log. Reopening the thread adopts that same client and the live log.
The saved file seals a still-open bubble as interrupted, so it is not the
source of truth while the detached client is alive. A room member is indexed
by `member_id` or `memberId`; a lookup that misses drops the reply.
The `--activity` panel lists every install profile with its status,
current tool, and group.

## Room awareness

Room dialogue is public by design. `RoomDialogueLog` records `message.user` and
`message.member` events when they are appended and maintains a per-member cursor.
Before a member turn, `turn-runner.mjs` receives the dialogue after that member's
cursor, excluding its own replies, oldest first. `planMemberPrompt` fits the
prompt to the existing 32K total and 8K per-message caps by keeping the newest
entries that fit and marking the omitted older entries with the explicit
truncation marker; the cursor advances only through entries actually included.
The cursor also advances only after `prompt.submit` succeeds, so a refused
submission retries with the same delta. Machine rows, peer-DM bodies, process or cron output,
command output, review summaries, and approvals are never recorded in the dialogue
log. A gateway reconnect clears member cursors; the dialogue history stays, so the
next prompt re-seeds from it.

The dialogue recap and member cursors are persisted with the room state. Hidden
gateway member sessions are new on relaunch, so persisted cursors do not suppress
the recap: the first prompt is seeded from the restored dialogue, then the member
cursor advances. A 0.99.11 state without the recap fields migrates its dialogue from
the visible bubbles on first load. Gateway session continuity is not provided in
1.0.

## Data row

The data row uses `session.info` and `session.usage` frames captured into
`PluginRoom.runtime_by_profile`. It shows model and reasoning effort, context
usage, latency, token rate, cache hit, compressions, subagents, totals, capacity,
credit spend, thinking, active tool, queued state, and focus. The plugin refreshes
the focused profile on the status interval, not every profile on every tick. The
row is width-budgeted, and `/statusbar [on|off|top|bottom]` controls its
placement.

## Peer sends and bot DMs

A `message.member` event carries `peer_targets` and `peer_names` when a reply
leads with another member's `@handle`. The reply still pulls that peer into the
next round. The sender's profile lens keeps the full reply body; hiding it behind
a thought summary made answers to the user vanish from that lens. `STAGE` shows
the same body. The name resolver trims trailing `:` or `.` so a leading member-reply mention
routes; a mention later in a member reply does not route. Bot-to-bot DMs stay
a feed rewrite, not this projection.

A local `message_agent` delivery records a `process_complete` row in the sender's
Bot Chat. The profile feed recognizes `bots/dm_delivery.py --run-delivery`,
resolves the recipient, and emits a dim ambient `<sender> messages <recipient>`
row. The command and private reply are withheld. Ordinary background-process
notices keep their normal rendering.

## Approvals

Each member poll reads `session.resume`. Its `prompts` table carries `prompt_id`
and `execution_generation`. A card answers with the canonical `approval.respond`
keys: `session_id`, `execution_generation`, `prompt_id`, and `choice`, plus the
optional `profile` routing field. The generation is coerced with `Number(...)`,
so a numeric string works and a missing or non-numeric value is refused.

The approval selection is ref-backed. Arrow sequences in the same input read are
counted before Enter, so a chunked Down plus Enter selects the highlighted
choice. Cards are filtered to the active profile lens, so one member's card never
overlaps another profile. The command wraps, and the choices are clickable. After
a successful answer the card is removed optimistically and a short notice appears.
The next poll confirms the state.

## Stop and continue

`/stop` cancels the discussion and interrupts active sessions. `/continue`
resumes a bounded discussion with a fresh budget.

## Screen budgets

Approval and profile-picker rows are deducted from the transcript viewport. The
approval command wraps to the available card width, and the picker scrolls.
An approval card is centered vertically. Its visible box starts at
`floor((rows - cardRows) / 2)`, the viewport above absorbs the freed rows, and a
spacer below keeps the composer and rail at the bottom. If the terminal cannot
fit that split, the card falls back to the bottom-of-transcript layout.

## Profile commands

A rail button's `/` menu paints Stage slash rows immediately, then fills in
registry commands, plugin quick rows, and skill entries from a cached
`commands.catalog` for that profile. On submit, Stage calls
`slash.exec` for the member's hidden session. A skill expands into a user payload
submitted through `prompt.submit`; a registry command output renders as a
command-tagged machine row. The skill turn is single-member and does not start
peer rounds.

## Event flow

Stage sends user text into the plugin room. The driver appends the user event,
plans responders, and drives the round's responders concurrently through the
gateway session RPCs; turns within one profile stay serialized. It emits
`turn.started` before session create/resume so the pending member bubble (with
animated dots) appears immediately; `turn.failed` and `turn.cancelled` remove
that placeholder. It appends `turn.started`, `message.member`, `turn.settled`, and
`room.activity` events to the local log. A subscriber in the UI is notified on
each append, so the transcript updates immediately. The 15 s poll is a backstop.
A member that cannot start surfaces a failed-turn machine notice.

## Rendering

Stage uses Ink with a fixed transcript viewport and incremental repainting. The
left rail buttons are lens views over the shared room state, not separate
sessions. The rail has a cursor separate from the active lens: arrow keys move
the cursor highlight, Enter activates it on an empty composer, Tab/Shift+Tab
activates the highlighted lens directly, and a click uses absolute `measureElement` hit-testing.
Moving the cursor does not clear unread counts or reload the transcript.

Bubbles are directional. The user's own bubbles and a peer-initiating bot bubble
sit left. Ordinary bot replies sit right. Ambient machine notices render as a
full-width centered row with no frame or speaker label. Completed bubbles always
render their full frame; there is no collapse toggle. Completed and in-progress
bubbles share one `at` epoch order, so a streaming reply keeps its turn timestamp.
Bubble headers carry a local `YYYY-MM-DD HH:MM` stamp; ambient rows carry it on
the tag line. A bubble header does not render a profile icon, and neither does the
status board; the rail uses the profile's colour block instead. The transcript viewport clips
horizontal overflow, so a wide glyph in a header cannot push the right rail.

Terminal mouse tracking is always on, so rail buttons and approval choices are
clickable. Native drag selection is not available. Per-bubble `❐` copy works;
arbitrary app-level text selection does not.

## Performance

Completed bubbles are memoized. Event notifications replace only the changed
status and bubbles. The persisted log is trimmed by the 64 MB state byte budget;
the in-memory transcript is capped at `MAX_LIVE_MESSAGES` (2000) bubbles.
State writes wait until no turn is still streaming, then debounce for 1 s, so a
mid-turn update does not serialize the full transcript.

Gateway frames are polled about once per frame. The 15 s poll
is the backstop. A presence wake is a no-op when the member is already awake.

The dead `useRoom` implementation was removed. The hosted room is the only active
path. The transcript viewport is virtualized and the visible tail is rendered
with precomputed bubble heights. Bubble heights are cached per bubble object and
re-derived only when the layout width, streaming tail budget, or displayed text
changes; a STAGE/lens switch reuses the unchanged heights. The transcript order,
lens, active set, tab order, and timeline buckets are memoized on their inputs,
so an already-laid-out render does no transcript work. The animation tick runs
only while boot progress, a spinner, a streaming bubble, or a connecting blink
is visible, so an idle ready room does not re-render once a second. Streamed
turn frames (`reasoning.delta`, `message.delta`, `tool.*`) are pushed as they
arrive, not on the tick.

The gateway dial target is cached per profile home in
`hermes-stage-grants.json`. The gateway `instance_id` validates it, so later
launches and reconnects mint only the host-scoped ticket.

The warm ticket broker holds one `hermes gateway tickets --serve` child per
profile home. `host-grant.py` prefers the broker's owner-only Unix socket and
falls back to the documented CLI. On a warm broker, a launch's ticket step takes
milliseconds instead of a new CLI plugin-loader pass. The broker exits after an
hour idle.

The transcript height budget uses the same `wrap-ansi` rule Ink applies, with
`trim: false` and `hard: true`. It counts ambient metadata rows and the reasoning
prefix and padding, so the virtual window and scrollbar match the rendered frame.

`layoutComposer` wraps the draft, includes the prompt on the first row, and
windows at most eight rows around the cursor. The composer's visible row count is
part of the fixed-chrome budget, so a growing draft shrinks the transcript
viewport instead of pushing chrome off-screen. The draft itself is not Stage
state. `ComposerHost` owns the text, caret, undo stack, and paste tokens, so a
glyph repaints the composer and not the transcript. A glyph that keeps the same
height is written onto the composer rows directly, so Ink does not rebuild the
transcript frame. Stage hears about the draft
only when the wrapped row count or the open slash menu's height changes.
A stream token that stays on the same bubble row is painted there directly.
Gateway frames are polled about once per frame. A new wrapped row, a tool
card, or the end of the turn still lays out the transcript.
A saved dial target survives a gateway restart. The instance id is updated
instead of forcing `gateway attach`. If that dial does not open, the cache is
dropped and attach runs once. Hidden member sessions are opened in the
background after the room is online, and a first message joins that session create
instead of starting another.
The profile feed queries SQLite on a worker that keeps each database open, so
the 15-second poll does not block the UI thread. A persisted cursor more than the
backlog window behind a profile's latest public row is reseeded to that row's
tail instead of replaying the gap. A feed bubble is written to the thread that
owns the profile (its group thread if grouped, else its solo thread), not to the
active thread; the active thread's seat filter would otherwise drop it and leave
an unread marker with no stored message. `feedThreadForProfile` resolves that
destination. The room file is written about one
second after every visible turn has finished,
not while a turn is still streaming.

Member turns run concurrently across the responders in a round and are read
with `session.resume`; turns within one profile stay serialized. The roster size
is not capped by the gateway.

## Limits

Boot progress covers Stage's own startup: ticket, socket, and roster. A
dependency sync that runs before the plugin is dispatched belongs to Hermes'
package system, not Stage.

The plugin drives each member turn with `prompt.submit` and reads the settled
turn with `session.resume`. Live frames (`message.start`, `reasoning.delta`,
`message.delta`, `tool.start`, `tool.complete`, `message.complete`) stream into
one turn bubble and are bound by `admission_id`. `session.resume` remains the
authority for the final turn and for approval prompts.

A pass, or an empty reply with no tool activity, renders a visible `(pass)`
marker instead of dropping the turn.

The default turn deadline is 30 minutes (`HERMES_STAGE_TURN_TIMEOUT_MS`). A
timeout interrupts the member session and reports the configured duration.

Member sessions are per-profile execution contexts by design. A single shared
session across profiles is not supported.

Cron jobs, public profile speech, and background or delegation notifications are
mirrored plugin-side from each profile's `state.db`. They do not live in the
plugin room log. Feed polling covers every profile for a crew-sized roster; above
the threshold it falls back to the default, focused, visible, and awake profiles.
A sleeping profile outside the window opens on first activation and loads its
latest public row then. Cron wake scans every roster profile, so a sleeping
profile wakes when its job enters the lead window. The gateway runs the job.

The data row shows context, latency, and token rate from the gateway session
usage frames. The plugin driver refreshes the focused profile on the status
interval.

The plugin room roster has no gateway cap and uses no sharding. Its message
budget scales with the roster as `max(2, floor(members / 2))`.

Known limits for 1.0: approval cards are unit-tested but no live approval turn was
exercised in the 1.0 verification; gateway member sessions do not resume across a
relaunch (the local transcript and bounded dialogue recap are the persistence
boundary); the profile feed covers only public Bot Chat, cron, and `bot_room`
sessions, so other sessions, subagents, and dispatcher workers stay invisible;
capacity and slot labels are display-only; the probed gates clamp SpeakCap; nothing pushes outside the TUI; cron
wake is presence only; and an unanswered approval card closes on timeout.

See also: [Development](development.md), [Security and disclosures](security.md).
