# Getting Started

This page covers the shortest path from a clean checkout to a running room.

## Requirements

- Hermes Agent with the native hosted-room surface (`groups.create`, `groups.log`,
  `groups.state`, `groups.send`). This install's gateway exposes it.
- **Node 22.5+** on `PATH` (Node 26 tested).
- The Stage dependencies installed once with npm.
- `hosted_rooms.profiles` entries for every non-default profile you want in the room
  (see [Configuration](configuration.md)).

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

Stage connects once to the default profile's gateway and creates (or adopts) one
hosted room. Every roster profile becomes a room member; their turns land on hidden
`Group: <room>` sessions. The roster is not hardcoded.

To restrict or order the roster:

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes stage
```

Use `HERMES_STAGE_PROFILES=all` for the full roster.

## Relaunching

Relaunching reuses the same room and member sessions. If the room was deliberately
disbanded, Stage falls back to the next stable room generation.

See also: [Using Stage](using-stage.md), [Configuration](configuration.md).
