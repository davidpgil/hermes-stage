# Native surfaces and process boundaries

This page records which Hermes surfaces the Stage plugin can call, from which
process, and how that was verified. It is the reference for any new bridge: a
`ctx.*` call written in `stage/*.mjs` is a `ReferenceError`, not a feature.

Evidence in this page is either **source-verified** (read in the installed
Hermes source) or **live-verified** (exercised on this host). Anything not
verified is listed under "Questions for the maintainer".

## Process map

| Component | Process | API | Evidence |
| --- | --- | --- | --- |
| Room driver, cursors, prompt assembly, prompt ledger, Ink UI | Node (`stage/entry.mjs`) | `stage/*.mjs` modules | `scripts/hermes-stage` execs `node stage/entry.mjs`; `__init__.py` `os.execve`s the same entry |
| CLI registration (`stage` subcommand) | Python plugin host | `ctx.register_cli_command` | `__init__.py` `register(ctx)` |
| Capacity probe | Python helper subprocess | `agent.secret_scope`, profile `model:` block | `stage/profile-capacity.py`, launched with `HERMES_STAGE_PY` |
| Gateway ticket mint / broker | Python helper subprocess | `hermes gateway attach`, `hermes gateway tickets --serve` | `stage/host-grant.py`, `stage/ticket-broker.py` |
| Sessions, approvals, dispatcher | Gateway process | WebSocket RPC | `stage/gateway-client.mjs` |
| Kanban workers | Gateway dispatcher | spawned by the dispatcher, not the plugin | `hermes kanban` CLI help |

The Python plugin host and the Node room driver are separate processes. The
plugin host runs `register(ctx)` once at plugin load; the room driver runs for
the life of the Ink host. A Python helper subprocess is a third process with no
`ctx` object.

## Surfaces reachable from Node

### Gateway RPCs (live-verified in the plugin's own call sites)

`stage/gateway-client.mjs` opens one host-scoped WebSocket and sends JSON-RPC
requests. The methods the plugin already calls:

- `session.create`, `session.resume`, `session.info`, `session.interrupt`,
  `session.redirect`
- `prompt.submit`, `prompt.receipt`
- `approval.respond`
- `config.get`, `config.set`
- `commands.catalog`, `slash.exec`
- `clipboard.paste`, `image.attach`
- `profiles.list`
- `client.capabilities`

### Gateway event frames (source-verified in the plugin)

`gateway.ready`, `skin.changed`, `session.info`, `session.usage`,
`review.summary`, `skills.changed`, `message.start`, `message.delta`,
`message.interim`, `message.complete`, `reasoning.delta`, `tool.start`,
`tool.complete`.

### Local files read by Node

- Profile `state.db` through `node:sqlite` with `readOnly: true`
  (`stage/profile-feed.mjs`).
- Profile `cron/jobs.json` with a bounded `stat` + read (`stage/cron-watch.mjs`).
- Room state and the optional prompt-ledger JSONL under the active profile home
  (`stage/stage-config.mjs`). Each room has its own state file
  (`hermes-stage-room-<id>.json`; the default room keeps
  `hermes-stage-room.json`), and the prompt ledger and fold request are per room
  (`stage/room-registry.mjs`).

### Shared Kanban board (read-only)

The board DB lives at the shared Hermes root, not the active profile home:
`hermes_cli/kanban_db.py` `kanban_home()` resolves `HERMES_KANBAN_HOME` else
`get_default_hermes_root()`, and `kanban_db_path()` returns
`<root>/kanban.db` for the default board. The file is owner-only (`0600`).
Tables: `tasks`, `task_links`, `task_comments`, `task_events`, `task_runs`,
`task_attachments`, `kanban_notify_subs`. A read-only `node:sqlite` connection
is the verified read path. `stage/kanban-mirror.mjs` uses it: it polls
`task_events` after a cursor seeded at the latest event id and emits one dim
machine row per new event, attributed to the task's assignee. The mirror never
writes the board.

### `hermes kanban` CLI (live-verified)

`hermes kanban --help` lists `create`, `link`, `show`, `comment`, `complete`,
`block`, `edit`, `assign`, `claim`, `swarm`, `dispatch`, `runs`, and more. A
Node or Python helper subprocess can run it. This is the documented write path
for a plugin that cannot call `ctx.dispatch_tool`.

## Surfaces reachable from Python only

These exist on the Python `PluginContext` and are **not** callable from Node:

| Surface | Location | Reachable from |
| --- | --- | --- |
| `ctx.inject_message(content, role, session_key=...)` | `hermes_cli/plugins_context.py` | Python plugin host only |
| `ctx.dispatch_tool(tool_name, args, **kwargs)` | `hermes_cli/plugins_context.py` | Python plugin host only |
| `ctx.llm.complete` / `complete_structured` | `agent/plugin_llm.py` | Python plugin host only |
| `plugin_data_dir(name)` / `plugin_db(name)` | `plugins/plugin_storage.py` | Python plugin host only |
| `ctx.register_tool`, `ctx.register_hook`, `ctx.register_command`, `ctx.register_skill`, `ctx.register_platform`, `ctx.register_context_engine` | `hermes_cli/plugins_context.py` | Python plugin host only |
| `agent.secret_scope` | `agent/secret_scope.py` | Python helper subprocess |

A Node feature that needs one of these goes through a documented Python helper
subprocess launched with `HERMES_STAGE_PY` (the `profile-capacity.py` pattern),
or it does not ship. The prompt-size ledger is deliberately Node-local for this
reason: it is an in-memory ring in the room driver, not a `plugin_db()` table.

## Kanban access path

- **Write:** `hermes kanban` CLI subprocess, or `ctx.dispatch_tool('kanban_*')`
  from the Python plugin host. Node cannot call `ctx.dispatch_tool`. The plugin
  itself does not write the board.
- **Read:** read-only SQLite on the shared board DB through
  `stage/kanban-mirror.mjs` (`readOnly: true`), polling `task_events` after a
  cursor seeded at the latest event id and filtered to the room's tenant
  (`tenant = <room id>`). The Python plugin host reads the same DB read-only in
  the `board_state` tool (tenant-filtered, bounded to 50 cards). The `--board`
  panel reads the same DB read-only through `boardSummary` (counts plus the
  first open card).
- **Group thread writes:** the Node room driver writes a group thread row
  (`rooms` kind `group`, status `active`/`archived`, `updated_at`) through
  `stage/group-registry.py`, a small Python helper subprocess launched with
  `HERMES_STAGE_PY` (the `profile-capacity.py` pattern). The helper writes the
  same plugin store (`plugin-data/hermes-stage/data.db`) with `busy_timeout`;
  the Python plugin host owns the tables and sees each change.
- **Room tag contract:** a room-tagged card carries `tenant = <room id>` (the
  default room is `stage`). A card without the room's tenant never appears in
  the room mirror or `board_state`.
- **Not permitted:** writing the board DB directly, or reading a control file
  or credential to reach the board.

## Stage protocol tools (Python plugin host)

`__init__.py` registers `read_room`, `search_room`, `room_state`,
`list_members`, `stage_rooms`, and `board_state` with `ctx.register_tool`
(toolset `hermes-stage`). The room tools read the caller's thread state file
under the active profile home (`get_hermes_home()`): the active group thread
that holds the profile, else its own `solo-<profile>` thread
(`state/hermes-stage-room-<thread id>.json`), which the Node room driver
writes; `read_room` and `search_room` page forward with `next_seq` when a cursor
is supplied; `list_members` lists
the install roster on demand (paged by `query` and `limit`, tombstones
excluded); `stage_rooms` lists or proposes a room in `plugin_db("hermes-stage")`
and refuses to resurrect an archived room;
`board_state` reads the room-tagged Kanban cards read-only (tenant = room id,
counts by status, parents, last comment). Results are bounded (50 entries, 2,000
characters per entry) and carry an explicit truncation marker. History is a tool
call, never part of a member prompt.

It also registers the bundled `stage-protocol` skill with `ctx.register_skill`
(loaded as `hermes-stage:stage-protocol`): the room protocol, the coordinator
card brief, the worker summary rule, and `[SILENT]` / `NO_REPLY`.

A scripted ten-worker board (local `stage/tests/swarm.test.mjs`) creates ten
worker cards plus a fan-in card, one summary each, and a coordinator synthesis
with no room transcript in the briefs. Live Kanban worker processes are still
the gateway dispatcher, not the plugin.

Live retest 2026-12-22 (tenant `stage-swarm-retest`, no `default` workers, no
review-lane verifier): three named-profile slices completed; the synthesizer
card completed in 157s with `synthesis.txt` and no Stage room read. The earlier
ten-worker `hermes kanban swarm` graph (`stage-swarm-brief`) finished ten named
slices and then blocked on Verify: `Kanban execution unknown; retained by owner`
(open upstream PRs #157877 / #151001).

It also registers the `stage-fold` command (`ctx.register_command`). The Node
room driver triggers it through the existing `slash.exec` RPC at a round
boundary; the handler calls `ctx.llm.complete_structured` with a JSON schema and
returns the folded items. A helper subprocess cannot call `ctx.llm` (it is a
plugin-host facade), so the plugin-host command is the bridge.

## Questions for the maintainer

- Whether `ctx.dispatch_tool` can be reached from a standalone Python helper
  subprocess (it needs a live plugin context and manager; not verified).
- Whether a plugin may write the board DB directly (only read-only is verified;
  writes should go through the CLI or the toolset).
- Whether `ctx.llm.complete_structured` is available in the gateway-hosted
  plugin context (the property is source-verified; not exercised live).
- Whether `ctx.inject_message` accepts a `session_key` for a hidden member
  session created through `session.create` (signature source-verified; not
  exercised live).
- Whether `ctx.register_skill` resolves as `plugin:stage-protocol` in the
  gateway-hosted context (source-verified re-export; not exercised live).
