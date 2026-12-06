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
- `HERMES_STAGE_PEER_BODIES=0` hides a peer-addressed member reply's body in a
  profile lens; the default keeps the body alongside the gray `<sender> → <recipient>`
  marker.
  `STAGE` always shows the body.
- Without the variable, every profile in `profiles.list` is included.

## Terminal mouse mode

Stage starts with terminal mouse tracking off, so plain drag selects text and
the terminal keeps its native copy behavior. When an approval card appears,
Stage enables tracking automatically so its choices can be clicked; after the
card is answered it returns to the saved preference. `Ctrl+G` toggles tracking
at runtime and shows a short notice describing how to select in the current
mode. With tracking on, **Shift+drag** selects text. Set `HERMES_STAGE_MOUSE=1`
before launch to start with tracking on.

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

- the model shown on the status board;
- the `base_url` for the brain's `cap n/n serial` label;
- the endpoint's slot count and context window.

The broker runs inside one profile's own home. It reads only that profile's top-level
`model:` block, binds the profile's own secret scope through `agent.secret_scope`,
reads the declared `key_env` with `get_secret`, and probes only a local/LAN endpoint.
The key is used for that probe request only and is never returned; Stage never
receives a credential. The plugin does not read `.env` directly; it binds the
profile's scope through the public `agent.secret_scope` API. Remote endpoints are
not probed; the probe degrades to the one-slot label, and every redirect is refused.
Slot counts are a llama-server feature. The status
board updates non-default model labels from the broker after startup.

The probe is display-only: the gateway's Discussion policy owns admission. A probe
failure degrades to a single-slot label rather than blocking the room.

## Room updates

The plugin notifies Stage immediately whenever it appends a room event; the UI
applies the new event and state right away. A slow 15 s poll remains only as a
backstop. The visible transcript is persisted locally. There is no per-token
stream; the driver reads each completed turn with `session.resume`.

## Controls

- Arrow keys move the tab cursor; Enter on an empty composer activates it. Tab /
  Shift+Tab activates directly; clicking a profile tab or `STAGE` activates it.
- `Ctrl+G` toggles terminal mouse tracking (`HERMES_STAGE_MOUSE=1` starts on;
  tracking is off by default and auto-enables while an approval card is open).
- `/stop` — `session.interrupt` for active member sessions.
- `/continue` — clears a bounded pause.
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
