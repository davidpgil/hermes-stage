# Configuration

Stage reads the roster from Hermes profiles and uses profile skins for presentation.
No profile names are hardcoded.

## Gateway prerequisites

Stage uses one plugin-owned hosted room over a host-scoped gateway connection. The
plugin's `host-grant.py` helper mints that ticket through the documented CLI: it
calls `hermes gateway attach --json --start` for the dial URL, then
`hermes gateway tickets --serve` with purpose `interactive` for the host-scoped
grant. No `hosted_rooms.profiles` entries are required, and the helper imports no
Hermes internals — so a Hermes release that moves core modules does not break it.
Set `HERMES_STAGE_HERMES_BIN` if the `hermes` CLI is not on `PATH`.

The first launch also starts `stage/ticket-broker.py`. It keeps one
`hermes gateway tickets --serve` child and serves later launches a fresh ticket
over an owner-only Unix socket (`$HERMES_HOME/state/hermes-stage-ticket-broker.sock`,
mode `0600`). The broker exits after an hour without requests and never logs or
writes a ticket. If it is absent or stale, `host-grant.py` falls back to the
documented CLI mint.

Every roster profile must be served by that gateway. On the normal multiplex
gateway, the host-scoped ticket serves every served profile, and the plugin creates
member sessions with `session.create {profile}`.

A standalone profile gateway can still serve its own profile; profiles owned by
another gateway would need that gateway's owner to be reachable. Stage does not use
`groups.*` room membership.

## Discussion limits

The plugin sets rounds and budget in `stage/plugin-room.mjs`:
`MAX_ROUNDS = 3` and `budgetFor(rosterSize) = max(10, rosterSize × 3)`.
There is no gateway `hosted_rooms` setting and no six-member roster cap. A full
round of the seated roster fits the budget.

## Roster filtering

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes stage
```

- The default profile is always included and placed first.
- `HERMES_STAGE_PROFILES=all` selects the full roster.
- Without the variable, every profile in `profiles.list` is included.

## Large rosters

Profile metadata is read for the full roster, but feed stores are opened only for
active profiles: the default profile, the focused profile, profiles visible in
the rail window, and awake profiles. Sleeping profiles outside the window are not
opened at boot; their latest public feed row loads on first activation. Cron wake
still scans every roster profile, so a sleeping profile wakes when its job enters
the lead window; the gateway runs the job. Feed work stays bounded for hundreds
of profiles.

## Terminal mouse mode

Terminal mouse tracking is always on so rail buttons and approval choices are
clickable. Native terminal drag selection is therefore not available. Per-bubble
copy is implemented; arbitrary app-level text selection is not.

## Profile skins

A profile's skin lives under that profile:

```text
~/.hermes/profiles/<profile>/skins/<profile>.yaml
```

The default profile uses the Hermes home's skin directory because its home is the
Hermes home itself.

Relevant presentation fields:

```yaml
branding:
  agent_name: "Display Name"
  icon: "icon"
colors:
  bubble_border: "#2c6cf2"
```

## Profile model and capacity

`profiles.list` returns an empty `model` for non-default profiles, and the hosted
room exposes no per-member session runtime. Stage therefore asks a **plugin-local,
profile-scoped capacity broker** (`stage/profile-capacity.py`) for:

- the model label shown in the focused data row when the gateway runtime is absent;
- the `base_url` for the brain's `cap n/n serial` label;
- the endpoint's slot count and context window.

The broker runs inside one profile's own home. It reads only that profile's top-level
`model:` block, binds the profile's own secret scope through `agent.secret_scope`,
reads the declared `key_env` with `get_secret`, and probes only a local/LAN endpoint.
The key is used for that probe request only and is never returned; Stage never
receives a credential. The plugin does not read `.env` directly; it binds the
profile's scope through the public `agent.secret_scope` API. Remote endpoints are
not probed; the probe degrades to the one-slot label, and every redirect is refused.
Slot counts are a llama-server feature. The data row updates the focused profile's
model label from the gateway runtime, falling back to the broker after startup.

The probe is display-only: the gateway's Discussion policy owns admission. A probe
failure degrades to a single-slot label rather than blocking the room.

## Room updates

The plugin notifies Stage immediately whenever it appends a room event; the UI
applies the new event and state right away. A slow 15 s poll remains only as a
backstop. The visible transcript is persisted locally. There is no per-token
stream; the driver reads each completed turn with `session.resume`.

## Controls

- Arrow keys move the rail cursor; Enter on an empty composer activates it. Tab /
  Shift+Tab activates directly; clicking a rail button activates it.
- **Mouse clicks** activate rail buttons and approval choices. The mouse wheel
  over the rail scrolls the profile window by one profile without moving the
  cursor; elsewhere it scrolls the transcript. Tracking is always on, so native
  terminal drag selection is not available; per-bubble copy is implemented, while
  arbitrary app-level text selection is not.
- `/statusbar [on|off|top|bottom]` toggles or moves the focused data row.
- `/stop` — cancels the discussion and interrupts active member sessions.
- `/continue` — resumes a bounded discussion with a fresh budget.
- Approvals — read from `session.resume` prompts per member session (each card
  carries `prompt_id` and `execution_generation`), answered with canonical
  `approval.respond`; the card is shown only in that member's lens.
- `@name` — routed by the plugin room's handles; display names are normalized to
  profile handles before sending.

## Removed plugin-side controls

These were part of the old session-per-profile design and are no longer used:

- Capacity gates and endpoint occupancy probing (`/props`, `/slots`).
- Lazy per-profile connections and cron-watcher waking.
- The public profile speech feed and cron-report mirroring.
- Local transcript persistence in `state/hermes-stage-room.json`.
- Idle `session.info` refresh and per-profile reconnect/session creation.

The durable room log is the transcript source; Stage keeps only in-memory bubbles.

## Theme and colors

Stage builds its palette from the active profile skin and terminal theme. Tool-call
headers and summaries intentionally use the fixed gray `#8A8F98`; mention tokens use
blue `#4DA6FF`.

See also: [Using Stage](using-stage.md), [Development](development.md).
