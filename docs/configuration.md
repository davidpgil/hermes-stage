# Configuration

Stage reads the roster from Hermes profiles and uses profile skins for
presentation. It does not hardcode profile names.

## Gateway

Stage uses one plugin-owned hosted room over a host-scoped gateway connection.
The plugin's `host-grant.py` calls `hermes gateway attach --json --start` for the
dial URL and `hermes gateway tickets --serve` with purpose `interactive` for the
host-scoped grant. You do not need `hosted_rooms.profiles` entries. The helper
imports no Hermes internals, so a Hermes release that moves core modules does not
break it. Set `HERMES_STAGE_HERMES_BIN` if the `hermes` CLI is not on `PATH`.

The first launch starts `stage/ticket-broker.py`. It keeps one
`hermes gateway tickets --serve` child and serves later launches over an
owner-only Unix socket at `$HERMES_HOME/state/hs-ticket.sock` (`0600`). The
broker exits after an hour without requests and never logs or writes a ticket.
If the broker is absent or stale, `host-grant.py` falls back to the documented
CLI.

The gateway must serve every roster profile. On the normal multiplex gateway, one
host-scoped ticket serves every served profile, and the plugin creates member
sessions with `session.create {profile}`. A standalone profile
gateway can serve its own profile; profiles owned by another gateway need that
gateway's owner to be reachable. Stage does not use `groups.*` room membership.

## Launcher environment

The fast launcher `scripts/hermes-stage` passes a fixed set of variables to the
Ink host: the locale and terminal variables, `PATH`, `HOME`, `NODE_OPTIONS`,
`NODE_ENV`, `NODE_PATH`, `PYTHONPATH`, the X11/Wayland and clipboard variables,
and the `HERMES_STAGE_*` variables. Other variables are not forwarded.

Set `NODE_ENV=production` to load the production React build. Without it React
loads `react.development.js`, which costs several times more per frame.

## Roster

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes-stage
```

The default profile is always included and placed first.
`HERMES_STAGE_PROFILES=all` selects the full roster. If the variable is unset,
Stage includes every profile in `profiles.list`.

Stage reads profile metadata for the full roster. A crew-sized roster polls every
profile's feed store; above the all-profile threshold, polls fall back to the default, focused,
visible, and awake profiles. Cron wake still scans every roster profile, so a
sleeping profile wakes when its job enters the lead window. The gateway runs the
job.

## Discussion limits

The plugin sets `MAX_ROUNDS = 3` and
`budgetFor(rosterSize) = max(2, floor(rosterSize / 2))`. There is no gateway
`hosted_rooms` setting and no six-member cap. A discussion pauses after half the
seated roster, and `/continue` resumes it with a fresh budget.

## Runtime scaling

- `HERMES_STAGE_SESSION_IDLE_MS`: idle session eviction TTL (default 30 min,
  minimum 60 s). An idle session past the TTL is dropped from the cache; the
  next turn re-creates it.
- `HERMES_STAGE_SESSION_CAP`: cached session cap (default 32, minimum 2). Over
  the cap, the least-recently used idle sessions are evicted.
- `HERMES_STAGE_WAKE_RATE_MAX`: member turns (wakes) allowed per profile per
  window (default 6).
- `HERMES_STAGE_WAKE_RATE_WINDOW_MS`: wake-rate window (default 60000 ms).
- `HERMES_STAGE_ROOM_TOKENS_PER_HOUR`: rolling hourly token budget per room
  (default 2000000; `0` disables it). Tokens use the prompt ledger's 4
  characters-per-token estimate.

A turn over the wake limit or the token budget is deferred with `turn.deferred`
(`wake_rate_limited` or `token_budget`) and does not advance the member cursor.
The capacity probe clamps the room's SpeakCap; admission is still the gateway's per-session busy
FIFO and the Kanban board bounds work processes.

## Threads and groups

- `HERMES_STAGE_GROUP_CAP`: group thread membership cap (default 4, clamped 2
  to 4). A mention that would exceed the cap does not pull the extra profile in.
- `HERMES_STAGE_GROUP_QUIET_MS`: quiet time before a group thread archives and
  its members return to their own threads (default 10 min, minimum 60 s).
- `HERMES_STAGE_SPEAK_CAP`: starting concurrent member-turn slots in a room
  (default 4). A clean settle adds one slot up to `HERMES_STAGE_SPEAK_CAP_MAX`
  (default 4); a failed turn halves the cap, down to 1. Extra responders wait
  for the next batch instead of all firing at once.
- `HERMES_STAGE_WORKER_STANDIN`: pin a named stand-in. Unset (or `auto`) picks
  the named profile with the fewest `running`+`ready` Kanban cards. The
  coordinator still synthesizes in Stage; this stand-in is only for spawned
  worker cards.
- `HERMES_STAGE_ACTIVITY`: set `1` to show the all-profile activity panel;
  `hermes-stage --activity` sets it.

Every profile is a thread (`solo-<profile>`). A mention edge extends the owner's
thread into a group (up to `HERMES_STAGE_GROUP_CAP`, default 4) that shares one
transcript; the thread id stays
the owner's solo id. The group registry reuses the plugin store (`rooms` kind
`group`, status `active`/`archived`); the Node driver writes it through
`stage/group-registry.py`. The rail lists the threads; a group thread renders a
`group · N` header followed by its member buttons.

## Swarm and the board

A room-tagged Kanban card carries `tenant = <room id>` (default room `stage`).
The coordinator profile reads the board with the `board_state` tool and creates
and links cards with the native `kanban_*` tools; the plugin never writes the
board. The room mirror shows only cards with the room's tenant. The bundled
`stage-protocol` skill carries the coordinator and worker protocol; a member
with nothing to add replies `[SILENT]` or `NO_REPLY`.

## Mouse mode

Terminal mouse tracking is always on so rail buttons and approval choices are
clickable. Native terminal drag selection is not available. Per-bubble copy is
implemented; arbitrary app-level text selection is not.

## Profile skins

A profile's skin lives under that profile:

```text
~/.hermes/profiles/<profile>/skins/<profile>.yaml
```

The default profile uses the Hermes home's skin directory because its home is the
Hermes home itself. Relevant presentation fields:

```yaml
branding:
  agent_name: "Display Name"
  icon: "icon"
colors:
  bubble_border: "#2c6cf2"
```

The gateway sends each served profile's resolved skin in the `gateway.ready`
payload (`profile_skins`, plus the connection's own `skin` and `skin_profile`).
Stage uses a profile's `colors.bubble_border` for that profile's rail avatar
block and bubble edge; the deterministic per-profile palette remains the
fallback when a skin defines no border colour. A live `skin.changed` frame
recolours that profile without rebuilding the room. Profile icons are not rendered;
the rail uses the profile's colour block.

## Per-profile display settings

Stage reads each profile's presentation config through the gateway's
`config.get` RPC (`key: full` and `key: reasoning`) with a bounded fan-out. It
never reads a profile's `config.yaml` or `.env` itself.

- `display.show_reasoning` (or the `reasoning` getter's `display`) decides
  whether that profile's member sessions enable `show_reasoning` and whether
  reasoning parts are kept in its bubbles. `HERMES_STAGE_SHOW_REASONING=0`
  (also `off`, `false`, or `no`) remains a global override that hides reasoning
  for every profile.
- `display.timestamps` controls the bubble stamp. Stage shows stamps by default
  on user and profile bubbles; set `display.timestamps: false` in a profile's
  config to hide them. Bubbles persisted before this setting keep their stamp.
- The profile's own skin branding is used for its display name when the profile
  has no `display_name`; the profile metadata still wins when present.

## Profile model and capacity

`profiles.list` returns an empty `model` for non-default profiles, and the hosted
room has no per-member session runtime. Stage asks a plugin-local, profile-scoped
capacity broker (`stage/profile-capacity.py`) for:

- the model label shown in the focused data row when the gateway runtime is absent;
- the `base_url` for the brain's `cap n/n serial` label;
- the endpoint's slot count and context window.

The broker runs inside one profile's home. It reads only that profile's top-level
`model:` block, binds the profile's own secret scope through `agent.secret_scope`,
and probes only a local or LAN endpoint. An unquoted inline YAML comment on a
`model` value is stripped before the endpoint is parsed, so a profile whose
`base_url` carries a trailing comment is still probed. The key is used for that
probe only and is never returned. Remote endpoints are not probed; the probe
falls back to a one-slot label, and every HTTP redirect is refused. Slot counts
are a llama-server feature.

The probe clamps the room's SpeakCap. The gateway's discussion policy still owns admission. A
probe failure gives a single-slot label rather than blocking the room. Probes
run through a bounded pool (`HERMES_STAGE_CAPACITY_CONCURRENCY`, default 4) and
results are cached for 30 seconds.

## Profile loading

Stage bounds and caches the per-profile gateway work:

- Session prewarm starts the default and focused profiles first, with at most
  two `session.create` calls in flight. Focusing a profile warms its session and
  its slash catalog in the background.
- `commands.catalog` is cached per profile for 30 minutes and invalidated by a
  `skills.changed` frame. A stale cache is served while a refresh runs. Typing
  `/` paints the Stage slash rows immediately, then fills in the gateway catalog.
- Per-profile display settings are fetched with a bounded fan-out and kept for
  the connection's lifetime; a reconnect refreshes them.

## Room updates

The plugin notifies Stage whenever it appends a room event. The UI applies the
event and state immediately. A slow 15 s poll is only a backstop. The visible
transcript is persisted locally and keeps the full room history; there is no
400-bubble default. Saved text, parts, and paste bodies are bounded, and the state
file has a 64 MB byte budget. Live turn frames stream as they arrive; the driver still reads each
completed turn with `session.resume`.

## Room awareness and state

Room dialogue is public by design. Each member keeps a cursor over the room's
`message.user` and `message.member` dialogue events, ordered oldest first. A turn
receives only dialogue after that member's cursor, excluding its own prior
replies, bounded to 32K total and 8K per message with an explicit truncation
marker. When the prompt cap is reached, the newest entries are kept and older
entries are marked truncated. Machine rows, peer-DM bodies, background-process or
cron output, command output, review summaries, and approval rows never enter a
member prompt.

The plugin persists a bounded dialogue recap and the member cursors with the
transcript in `$HERMES_HOME/state/hermes-stage-room.json`, or the path in
`HERMES_STAGE_ROOM_STATE`. Unread markers are a separate global store at
`state/hermes-stage-unread.json`, or the path in `HERMES_STAGE_UNREAD_STATE`;
they survive relaunch and thread switches until the profile's thread is opened.
Hidden gateway sessions
are new after a relaunch, so the first prompt is seeded from the restored dialogue
recap instead of a persisted cursor. A room state written by 0.99.11 without the
recap fields restores its bubbles and paste bodies intact.

The 1.0 contract freezes the launcher `hermes-stage`, the version 1 state file,
and these environment variables:

- `HERMES_STAGE_HOME`: profile home for state, grants, and feed defaults.
- `HERMES_STAGE_PROFILES`: roster filter and order; `all` selects every profile.
- `HERMES_STAGE_ROOM_STATE`: transcript, dialogue recap, and cursor state path.
- `HERMES_STAGE_FEED_STATE`: profile feed cursor JSON path.
- `HERMES_STAGE_UNREAD_STATE`: global unread marker JSON path.
- `HERMES_STAGE_FEED_BACKLOG_SECONDS`: stale-cursor reseed window in seconds
  (default 86400).
- `HERMES_STAGE_HERMES_BIN`: the `hermes` CLI path used by the ticket helper.
- `HERMES_STAGE_PY`, `HERMES_STAGE_PYTHONPATH`, `HERMES_STAGE_ROOT`: Hermes
  interpreter and import roots for the plugin-owned helpers and capacity broker.
- `HERMES_STAGE_TURN_TIMEOUT_MS`: member turn deadline in milliseconds (minimum
  60000, default 1800000).
- `HERMES_STAGE_SESSION_CREATE_TIMEOUT_MS`: `session.create` deadline
  (minimum 60000, default 180000).
- `HERMES_STAGE_PROFILE_FEED_MS`: feed poll interval (minimum 5000, default
  15000).
- `HERMES_STAGE_STATUS_REFRESH_MS`: focused data-row refresh interval.
- `HERMES_STAGE_SCROLL_SPEED`: base wheel rows per event.
- `HERMES_STAGE_RESERVED_SLOTS`: slots held back from the capacity label.
- `HERMES_STAGE_RECONNECT_MAX`: reconnect attempt ceiling. `0` disables reconnect.
- `HERMES_STAGE_RPC_INFLIGHT`: gateway RPC concurrency window (default 8).
- `HERMES_STAGE_SHOW_REASONING`: set `0`/`off`/`false`/`no` to hide reasoning
  for every profile; unset follows each profile's `display.show_reasoning`.
- `HERMES_STAGE_CAPACITY_CONCURRENCY`: capacity-probe pool size (default 4).
- `HERMES_STAGE_PROMPT_SIZE`: set `1` to show the prompt-size debug panel and
  write the prompt-ledger JSONL log; unset keeps the panel hidden.
- `HERMES_STAGE_BOARD`: set `1` to show the room-tagged Kanban board panel
  (read-only); `hermes-stage --board` sets it.
- `HERMES_STAGE_ADDRESS_FILTER`: unset (the default) delivers only the entries
  addressed to a member. Set `0`/`off`/`false`/`no` to keep the bounded peer
  delta.
- `HERMES_STAGE_MAX_MEMBERS`: room membership cap (default 8, clamped 2 to 8).
  A single room never carries the whole install roster in its header; the rest
  of the roster is available through the `list_members` tool.
- `HERMES_STAGE_ROOM`: room id this launch serves (default `stage`). The room
  registry in `plugin_db("hermes-stage")` holds its explicit membership. Each
  room keeps its own state file: the default room uses
  `state/hermes-stage-room.json`, and any other room uses
  `state/hermes-stage-room-<id>.json` (the prompt ledger and fold request follow
  the same per-room naming).
- `HERMES_STAGE_FORK`: Git fork used by the catalog release helper.

## Prompt-size ledger

The room driver keeps a bounded in-memory ring of per-turn prompt-size entries:
`{profile, room, round, injected_chars, injected_tokens, events_delivered,
events_skipped, fan_out, at}`. `injected_tokens` splits the prompt into the
static role/room header, the folded summary head (0 until the summary chain
exists), and the volatile delta since the member cursor. Token counts are
estimates at four characters per token, rounded up; `injected_chars` keeps the
exact character counts so the estimate is auditable.

The ledger is observability only and never changes prompt assembly. It lives in
the Node room driver, not `plugin_db()`, because the Python plugin host is a
separate process. `hermes-stage --prompt-size` (or `HERMES_STAGE_PROMPT_SIZE=1`)
shows a separate debug row beside the data row and appends each entry to
`hermes-stage-prompt-ledger.jsonl` next to the room state file.

## Addressed-delta mode

Addressed-delta mode is the default. Unset `HERMES_STAGE_ADDRESS_FILTER` narrows
member delivery to the entries addressed to that member: a direct `@mention`, or
a peer reply that cites the member's handle. The catchup window ends at the last
addressed entry, so the cursor
advances only through delivered entries. Entries with no `addresses` field
(written before this mode existed) stay addressed to everyone, so flipping the
flag never blinds a member to old history.

The addressed prompt keeps the static role/room header and replaces the delta
with sender-attributed lines such as `Message from @coder (round 7, triggered by
@you): ...`. Rounds inside the window that carried messages but none addressed
to this member appear as a mechanical note (`Round 7: 3 messages, 0 addressed to
you`). The delta is capped at about 2,000 tokens (8,000 characters) plus the
static header, with the explicit truncation marker.

The flag is on by default since Phase 3 (the summary head exists); set
`HERMES_STAGE_ADDRESS_FILTER=0` (or `off`/`false`/`no`) to keep the bounded peer
delta.

## Summary chain

The room driver folds the dialogue into a round-keyed, appendable state head
(`stage/summary-chain.mjs`): decisions, owners, open questions, file paths, and
unresolved failures. A fold runs at a round boundary when K rounds (4) passed
since the last fold or M entries (12) accumulated. The head is capped at about
2,000 tokens (8,000 characters); the oldest items are trimmed first.

The model call runs in the Python plugin host through the `stage-fold` command
(`ctx.register_command`), which calls `ctx.llm.complete_structured` with a JSON
schema and returns the new items. A helper subprocess cannot call `ctx.llm`, so
the plugin-host command is the bridge. The fold runs off the round loop; a
failure leaves the previous head in place. The head rides in the member prompt
as the summary part, between the static header and the volatile delta.

## Kanban mirror and room tools

The room driver mirrors the shared Kanban board read-only: `stage/kanban-mirror.mjs`
polls `task_events` on the default board DB (`<root>/kanban.db`, or
`HERMES_KANBAN_DB` when pinned) and emits one dim machine row per
non-heartbeat event, routed to the assignee's thread and the active thread. The cursor seeds at the latest event id, so a
restart does not replay board history. The plugin never writes the board; card
creation and progress go through the `kanban_*` tools or the `hermes kanban` CLI.

The Python plugin host registers `read_room`, `search_room`, `room_state`,
`list_members`, `stage_rooms`, and `board_state` (toolset `hermes-stage`). The
room tools read the caller's thread state file under the active profile home
(`state/hermes-stage-room-<thread id>.json`; the default room keeps
`state/hermes-stage-room.json`). `read_room` and `search_room` page forward with
`next_seq` when a cursor is supplied; `stage_rooms` refuses to resurrect an
archived room. Results are bounded
and carry an explicit truncation marker.

## Room membership and the roster tax

A room seats at most `HERMES_STAGE_MAX_MEMBERS` members (default 8, clamped 2 to
8): the default profile first, then the rest in rank or name order. The header
lists only the room's members' handles, so the header token count stays constant
as the install roster grows. The rest of the install roster is discovered on
demand through the `list_members` tool (paged by `query` and `limit`), never in
the prompt. Tombstones (`.deleted`, dot-prefixed parked dirs) never resolve.

Rooms are small fixed-membership teams stored in `plugin_db("hermes-stage")`
(`rooms` and `room_members` tables). The Python plugin host owns the tables; the
Node room driver reads them read-only (`stage/room-registry.mjs`). A room has a
kind (`coordinator` 5 to 8, `work` 2 to 6, `bulletin` announce-only), a
coordinator profile (default `default`), and an optional board slug. The
`stage_rooms` tool lists rooms and proposes one; membership stays explicit, and
tombstones never enter a room. When the registry has the room named by
`HERMES_STAGE_ROOM`, its explicit membership wins over the launch roster.

The state file has these version 1 fields: `version`, `savedAt`, `bubbles`,
`dialogue`, and `memberCursors`. The `dialogue` entries are bounded recap rows
with `seq`, `kind`, `speaker`, `text`, `at`, and an optional `profile`;
`memberCursors` maps a profile to its last consumed dialogue sequence.

## Controls

- Arrow keys move the rail cursor; Enter on an empty composer activates it.
- On a default launch, the rail's top thread is selected. Only that profile
  shows its sub rows; profiles below it hide them.
- The leaf history panel scrolls with PgUp/PgDn, the mouse wheel, or its
  scrollbar. Click or drag the scrollbar to jump or scroll.
- Tab / Shift+Tab activates the next lens directly. Clicking a rail button also
  activates it. Switching a lens moves the rail cursor to that lens's own
  button, so only one profile is highlighted.
- The mouse wheel over the rail scrolls the profile window without moving the
  cursor. Elsewhere it scrolls the transcript.
- `/statusbar [on|off|top|bottom]` toggles or moves the focused data row.
- `/stage rooms` lists the registry rooms; `/stage compact` folds the room state
  head now.
- `/stop` cancels the discussion and interrupts active member sessions.
- `/continue` resumes a bounded discussion with a fresh budget.
- Approvals come from each member's `session.resume` prompts and answer with
  `approval.respond`. The card appears only in that member's lens.
- `@name` routes through the plugin room handles. Display names are normalized
  to profile handles before sending.

## Legacy design

The older session-per-profile build is retired. Current Stage owns one room log
and drives each profile through gateway sessions. The local room-state JSON stores the visible transcript and the bounded dialogue
recap, not gateway session state.
Hidden gateway member sessions are created per launch; the 1.0 persistence boundary
is the local transcript plus the seeded recap, not resumed gateway sessions.

## Theme

Stage builds its palette from the active profile skin and terminal theme. Tool
headers and summaries use the fixed gray `#8A8F98`; mention tokens use
`#4DA6FF`.

See also: [Using Stage](using-stage.md), [Development](development.md).
