# Hermes Stage

A terminal room for several Hermes profiles. One process, one gateway socket.

## How to use

Install once from [Getting started](docs/getting-started.md), then launch:

```sh
hermes-stage
```

The launcher defaults to the production React build. Set `NODE_ENV=development`
to run the development build. Use the one-word launcher; `hermes stage` pays the
CLI plugin loader and may report that `stage` is not a command.

- Space enters the room when the gateway is ready.
- Type a message and press Enter. A bare `STAGE` line goes to the last speaker (or the default profile if nobody has spoken).
- Address a profile with `@name`. There is no broadcast token.
- Click a rail button to open that profile's thread. Escape returns to the hall.
- Click a leaf sub-row to open its reasoning panel; the leaf composer asks the parent profile to steer it.
- `/quit` exits and drops the gateway socket.

Optional roster filter:

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes-stage
```

## How it works

```mermaid
flowchart LR
  Op[Operator] -->|hermes-stage| Stage[Hermes Stage]
  Stage -->|one WebSocket| Gw[Hermes gateway]
  Gw --> Sess[Per-profile sessions]
  Op -->|Enter| Stage
  Stage -->|prompt.submit| Gw
  Gw -->|events| Stage
  Stage --> Room[Room transcript]
  Stage -.->|read-only| Board[Kanban board]
```

Stage is an Ink host. Member turns run through the gateway. The room file is local. Durable work lives on the Kanban board, not in the transcript. The room driver, hosted-room hooks, event projection, keyboard input, and transcript render helpers are split into small modules so each surface stays testable. The composer cursor counts grapheme clusters, so an emoji or a combining character edits as one cell. The extracted stores take only the state they use.

Current release: **1.22.5**

[Changelog](CHANGELOG.md) · [docs/index.md](docs/index.md) · [Getting started](docs/getting-started.md) · [Using Stage](docs/using-stage.md) · [Configuration](docs/configuration.md) · [Architecture](docs/architecture.md) · [Development](docs/development.md) · [Security](docs/security.md)

MIT. See [LICENSE](LICENSE).
