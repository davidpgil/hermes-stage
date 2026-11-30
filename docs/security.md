# Security and Disclosures

Hermes Stage is a local terminal client. It does not modify Hermes core. It opens
loopback WebSocket connections to local gateways. Capacity is read by a plugin-local,
profile-scoped broker: each probe runs inside one profile's own home and returns only
slot/context numbers and display metadata to Stage. Stage never receives a profile
credential, and it opens no other connections.

## Disclosure summary

- Launches the plugin's local `host-grant.py` helper — which invokes the documented
  `hermes gateway attach` / `hermes gateway tickets` CLI — and a local Node process.
  The plugin imports only the allowlisted public `hermes_constants.get_hermes_home`
  helper; it uses no private Hermes internals.
- Opens loopback WebSocket connections to local Hermes gateways.
- Runs `stage/profile-capacity.py` once per profile home for the display-only capacity
  label. That helper reads only the profile's top-level `model:` block and resolves
  that profile's own `key_env` from that profile's `.env`; it probes only that
  profile's configured endpoint and returns only `{slots, ctx, model, base_url}`.
  Stage never receives a provider credential. Remote endpoints are not probed
  without a profile credential.
- Stage does hold the one host-scoped gateway ticket it must dial; the ticket is
  never printed or logged.
- The occupancy `/slots` read remains unauthenticated.
- Stage's host environment and the Hermes CLI environment are allowlisted; provider
  secrets are not passed to Stage or inherited by the helper/CLI.
- Writes the room transcript to `$HERMES_HOME/state/hermes-stage-room.json`, or to the
  path set by `HERMES_STAGE_ROOM_STATE`.
- Uses only public npm dependencies (`ink`, `react`, `string-width`); no private Hermes
  npm package is required.
- Contains no self-updating code.

## Trust boundaries

Profile skins are configuration, not code. `branding.pass_ack` is a display string
and is rendered as text; it is not evaluated.

Approval cards display gateway-provided commands and choices. The client routes the
selected choice back to the gateway; it does not execute the command itself.

See also: [Architecture](architecture.md), [Development](development.md).
