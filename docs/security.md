# Security and disclosures

Hermes Stage is a local terminal client. It does not change Hermes core. It
opens loopback WebSocket connections to local gateways and, for local or LAN
model endpoints, a read-only HTTP probe. Capacity is read by a plugin-local,
profile-scoped broker. Each probe runs inside that profile's home, binds the
profile's own secret scope through the public `agent.secret_scope` API, reads
the configured `key_env` with `get_secret`, and returns slot and context numbers
to Stage. Stage never receives a profile credential.

## What Stage runs

- The plugin's local `host-grant.py` (which calls the documented
  `hermes gateway attach` and `hermes gateway tickets` CLI) and a local Node
  process. The plugin imports only public plugin APIs
  (`hermes_constants.get_hermes_home` and `agent.secret_scope`), not private
  Hermes internals.
- After the first launch, `stage/ticket-broker.py` keeps one
  `hermes gateway tickets --serve` child for the profile home. Later launches get
  a ticket over a Unix socket (`0600`) in `$HERMES_HOME/state` (the broker
  creates the directory `0700` when absent). Tickets cross that socket only and
  are never logged or written to disk. The broker exits after an hour without
  requests.
- `stage/profile-capacity.py` once per profile home for the capacity
  label. It reads only the profile's top-level `model:` block, binds the profile's
  own secret scope, reads `key_env` with `get_secret`, and probes only a local or
  LAN endpoint. The key is sent only to a loopback endpoint; a LAN endpoint is
  probed without the credential. It uses the key for that probe only and never
  prints, caches, or returns it to Stage. The plugin does not read `.env` directly.
  Stage does not probe remote endpoints and refuses every redirect.
- Stage holds the host-scoped gateway ticket it dials. The broker prints the
  dial target, including the ticket, to the room driver's stdout; the ticket is
  never logged or written to disk.

## Environment and storage

Stage allowlists its host environment and the Hermes CLI environment. Provider
secrets do not pass through Stage's environment.

Stage writes the room transcript, dialogue recap, member cursors, and unread
counts to a per-thread file `$HERMES_HOME/state/hermes-stage-room-<thread id>.json`
(the default hall uses `hermes-stage-room.json`).
`HERMES_STAGE_ROOM_STATE` overrides that path. Stage bounds saved text, parts, and paste bodies, and
the state file has a byte budget.

Stage uses only public npm dependencies: `ink`, `react`, `string-width`, and
`wrap-ansi`. It contains no self-updating code.

## Trust boundaries

Profile skins are configuration, not code. `branding.pass_ack` is a display
string, rendered as text and not evaluated.

Approval cards show commands and choices from the gateway. Stage sends the
selected choice back to the gateway. It does not execute the command itself.

## Room dialogue is public

Room dialogue is public by design and the rule is "room dialogue is public,
everything else stays per-profile". User messages, including messages routed to
one profile lens, and member replies enter only the members they address (the
addressed-delta catch-up; 32K total, 8K per message, newest kept). The dialogue
recap and member cursors are persisted with the room state and are bounded.
Machine rows, peer-DM bodies, background-process or cron output, command output,
review summaries, and approval rows never enter another profile's prompt. The display withholds the
same rows. Context injection changes prompts only; the profile-scoped
credential isolation of the capacity broker stays unchanged.

See also: [Architecture](architecture.md), [Development](development.md).

## Rule-zero re-check (2026-12-22)

- No `dict(os.environ)` / full-env spawn in `stage/` or `scripts/`. Child
  environments are allowlisted (`STAGE_ENV_KEEP`, helper env maps).
- No direct `.env` read. Capacity uses `agent.secret_scope` / `get_secret`.
- `python3 scripts/hermes-stage --dry-run --home ~/.hermes` resolved entry,
  install, node, and `HERMES_STAGE_PY` (exit 0).
- Live launch (100x36 PTY, same home): title galaxy and logotype painted, then
  `PRESS SPACE TO BEGIN`. Process killed without entering the room (no registry
  probe). `hermes plugins validate .` passed. `capabilities: []`.
- Writes stay in plugin_db, per-thread state files, and the read-only Kanban
  mirror. Board writes stay on the Kanban CLI / tools, not a plugin DB write.
