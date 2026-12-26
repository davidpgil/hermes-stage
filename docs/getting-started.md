# Getting started

This is the shortest path from a checkout to a running room.

## Requirements

- Hermes Agent **v1.0.4 or later** with a gateway that serves the roster profiles.
  Stage mints a host-scoped ticket through the public attach API. `groups.*`
  methods are not required.
- **Node 22.5+** on `PATH`. Node 26 is tested.
- The Stage npm dependencies installed once.
- Every non-default profile served by the gateway. See
  [Configuration](configuration.md).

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
hermes-stage
```

The launcher defaults to the production React build. Set `NODE_ENV=development`
to run the development build.

Stage opens one gateway connection and one plugin room. Each roster profile
becomes a member. The plugin creates member sessions with
`session.create {profile}` and reads settled turns with `session.resume`. The
roster is not hardcoded and is not capped at six.

To restrict or order the roster:

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes-stage
```

Use `HERMES_STAGE_PROFILES=all` for the full roster.

## Relaunching

A relaunch restores the visible transcript locally and seeds each member's first
prompt from the persisted dialogue recap. Hidden gateway member sessions are created
new; gateway session continuity is not provided in 1.0.

See also: [Using Stage](using-stage.md), [Configuration](configuration.md).
