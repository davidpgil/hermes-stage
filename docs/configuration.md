# Configuration

Stage reads the roster from Hermes profiles and uses profile skins for presentation.
No profile names are hardcoded.

## Hosted-room prerequisites

Stage uses one gateway-owned hosted room. A profile-bound connection seats its own
profile plus the profiles named in `hosted_rooms.profiles`:

```yaml
hosted_rooms:
  profiles:
    nei: /home/<user>/.hermes/profiles/nei
    alys: /home/<user>/.hermes/profiles/alys
```

The name must match the destination profile name and the value must be that profile's
absolute, resolved home. A served profile must have a live owner (the multiplex
gateway or its own standalone gateway).

A host-scoped connection (Desktop's shared socket) seats served siblings without
entries. Stage connects as a profile-bound client, so the entries are required for a
multi-profile room.

## Discussion limits

The gateway owns scheduling. Set the ceilings in the root home that holds the room
store (`~/.hermes/config.yaml`):

```yaml
hosted_rooms:
  discussion:
    max_rounds: 3
    max_messages: 30
```

Both are positive integers; invalid values fall back to the defaults (3 rounds / 10
replies) with a warning. `max_messages` must be at least the number of members you
expect to reply in one round. The store's own member cap is 128.

Restart the owning gateway after changing these values.

## Roster filtering

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes stage
```

- The default profile is always included and placed first.
- `HERMES_STAGE_PROFILES=all` selects the full roster.
- Without the variable, every profile in `profiles.list` is included.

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
room exposes no per-member session runtime. Stage therefore reads each profile's
`config.yaml` `model:` block for:

- the model shown on the status board;
- the `base_url` probed for the brain's `cap n/n serial` label;
- the `key_env` resolved from the process or the root `~/.hermes/.env`.

The probe is display-only: the gateway's Discussion policy owns admission. A probe
failure degrades to a single-slot label rather than blocking the room.

## Room polling

Stage reads `groups.state` and `groups.log` every 2 s while the room is open. It
starts near the room's current `next_seq`, so a relaunch does not replay the whole
history. There is no per-token stream in hosted mode.

## Controls

- `/stop` — `groups.stop`; asks the gateway to stop the room's live work.
- `/continue` — `groups.continue`; grants one more budget after a bounded discussion.
- Approvals — pending actions from `groups.state`, answered with `groups.approve`.
- `@name` — routed through the gateway's member handles; display names are normalized
  to profile handles before sending.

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
