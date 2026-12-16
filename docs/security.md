# Security and Disclosures

Hermes Stage is a local terminal client. It does not modify Hermes core. It opens
loopback WebSocket connections to local gateways and, for local/LAN model
endpoints, a display-only HTTP probe. Capacity is read by a plugin-local,
profile-scoped broker: each probe runs inside one profile's own home, binds that
profile's secret scope through the public `agent.secret_scope` API, reads the
configured `key_env` with `get_secret`, and returns only slot/context numbers and
display metadata to Stage. Stage never receives a profile credential.

## Disclosure summary

- Launches the plugin's local `host-grant.py` helper — which invokes the documented
  `hermes gateway attach` / `hermes gateway tickets` CLI — and a local Node process.
  The plugin imports only public plugin APIs (`hermes_constants.get_hermes_home`
  and `agent.secret_scope`); it uses no private Hermes internals.
- After the first launch, `host-grant.py` starts `stage/ticket-broker.py`, which
  holds one `hermes gateway tickets --serve` child for the profile home and serves
  later launches over a Unix socket in `$HERMES_HOME/state` (`0600`; the broker
  creates that directory `0700` when absent). Tickets cross that socket only, are
  never logged or written to disk, and the broker exits after an hour without
  requests.
- Opens loopback WebSocket connections to local Hermes gateways.
- Runs `stage/profile-capacity.py` once per profile home for the display-only capacity
  label. That helper reads only the profile's top-level `model:` block, binds the
  profile's own secret scope through `agent.secret_scope`, reads the declared
  `key_env` with `get_secret`, and probes only a local/LAN endpoint. The key is used
  for that probe request only; it is never printed, cached, or returned to Stage. The
  plugin does not read `.env` directly; it binds the profile's scope through the
  public `agent.secret_scope` API. Remote endpoints are not probed; every redirect is
  refused.
- Stage does hold the one host-scoped gateway ticket it must dial; the ticket is
  never printed or logged.
- The display-only capacity probe requests `/props`; it sends the profile-scoped
  Bearer key when `key_env` exists and otherwise runs unauthenticated. Every
  redirect is refused.
- Stage's host environment and the Hermes CLI environment are allowlisted; provider
  secrets are not passed through Stage's environment. The capacity helper resolves
  one profile key through that profile's own scoped secret mapping, uses it for the
  probe, and never returns it.
- Writes the room transcript to `$HERMES_HOME/state/hermes-stage-room.json`, or to the
  path set by `HERMES_STAGE_ROOM_STATE`.
- Uses only public npm dependencies (`ink`, `react`, `string-width`, `wrap-ansi`);
  no private Hermes npm package is required.
- Contains no self-updating code.

## Trust boundaries

Profile skins are configuration, not code. `branding.pass_ack` is a display string
and is rendered as text; it is not evaluated.

Approval cards display gateway-provided commands and choices. The client routes the
selected choice back to the gateway; it does not execute the command itself.

See also: [Architecture](architecture.md), [Development](development.md).
