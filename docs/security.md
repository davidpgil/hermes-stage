# Security and Disclosures

Hermes Stage is a local terminal client. It does not modify Hermes core. It opens
loopback WebSocket connections to local gateways and sends **unauthenticated**
capacity probes to each profile's configured model endpoint (which may be remote);
it does not read or transmit API credentials, and it opens no other connections.

## Disclosure summary

- Launches the plugin's local `host-grant.py` helper — which invokes the documented
  `hermes gateway attach` / `hermes gateway tickets` CLI — and a local Node process.
  The plugin imports only the allowlisted public `hermes_constants.get_hermes_home`
  helper; it uses no private Hermes internals.
- Opens loopback WebSocket connections to local Hermes gateways.
- Sends unauthenticated `GET /props` and `GET /slots` probes to each profile's
  configured model `base_url` for the display-only capacity label; no API key or
  `.env` secret is read or sent.
- Does not read or transmit credentials.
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
