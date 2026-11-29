# Getting Started

This page covers the shortest path from a clean checkout to a running room.

## Requirements

- Hermes Agent whose gateway serves the roster profiles. Stage mints a host-scoped
  ticket from the public attach API; `groups.*` methods are not required.
- **Node 22.5+** on `PATH` (Node 26 tested).
- The Stage dependencies installed once with npm.
- Every non-default profile must be served by the gateway (see
  [Configuration](configuration.md)).

## Install from a local checkout

```sh
cd ~/.hermes/plugins/hermes-stage/stage
npm install --no-audit --no-fund
cd ~/.hermes/plugins/hermes-stage
hermes plugins enable hermes-stage
```

## Install from the catalog

```sh
hermes plugins install hermes-stage
cd ~/.hermes/plugins/hermes-stage/stage
npm install --no-audit --no-fund
hermes plugins enable hermes-stage
```

## First run

```sh
hermes stage
```

Stage connects once with a host-scoped gateway ticket and owns one plugin room.
Every roster profile becomes a room member; the driver creates member sessions with
`session.create {profile}` and reads turns with `session.resume`. The roster is not
hardcoded and is not capped at six.

To restrict or order the roster:

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes stage
```

Use `HERMES_STAGE_PROFILES=all` for the full roster.

## Relaunching

Relaunching reuses the same room and member sessions. If the room was deliberately
disbanded, Stage falls back to the next stable room generation.

See also: [Using Stage](using-stage.md), [Configuration](configuration.md).
