# Hermes Stage

Hermes Stage is a CLI for multi-agent workflows. I made this so I can have the experience of interacting with a team of agents from the comfort of a terminal interface.

- Mention by name and profiles auto-group
- Easily watch and steer agent delegations, leaves, and swarms
- cron viewer interface for viewing profiles schedule list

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
- A blue `●` marks a finished unread reply. It appears when the turn settles, not while text is still arriving. Clicking that profile clears it. A new turn clears it until that turn settles.
- On launch the rail selects the top thread; only that profile shows its sub-rows.
- Click or drag the transcript scrollbar to scroll; Alt+click a colored segment jumps to that profile's latest bubble.
- Click a leaf sub-row to open its reasoning panel; the leaf composer asks the parent profile to steer it.
- The leaf history panel scrolls with PgUp/PgDn, the wheel, or its own scrollbar.
- `/quit` and `/exit` exit and drop the gateway socket. Ctrl+C restores the terminal before exit.

Optional roster filter:

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes-stage
```

## How it works

```mermaid
flowchart TB
  You[One terminal for the team] --> Stage[Hermes Stage]
  Stage --> Name["Mention by name"]
  Name --> Group[Named profiles share one conversation]
  Stage --> List[Side list]
  List --> Swarm[Watch a swarm of named workers]
  List --> Leaf[Watch a live child and ask the parent to steer]
  List --> Card[Watch a handed-off card]
  List --> Cron[Open a profile schedule and read a job]
  Swarm --> Answer[One profile writes the answer you read]
```

Stage is one terminal for several profiles. A name can pull those profiles into one conversation. The side list is where you watch a swarm, a live child, a handed-off card, and a profile's schedule. A past worker run stays on that list and opens the run that has the reasoning. PgUp and PgDn scroll that transcript. The wheel does too. Ctrl+C leaves a clear screen and does not print Killed. A newline starts a new row, and the scrollbar stays inside the border. Member turns run through the gateway. The room file is local. Durable work lives on the Kanban board, not in the transcript. The room driver, hosted-room hooks, event projection, keyboard input, and transcript render helpers are split into small modules so each surface stays testable. The composer cursor counts grapheme clusters, so an emoji or a combining character edits as one cell. The extracted stores take only the state they use.

## Dependencies

Runtime:

- Hermes Agent 1.0.4 or later, with a gateway that serves the roster profiles.
- Node 22.5 or later on `PATH`, including the built-in `node:sqlite` module.
  Node 26 is tested.
- Python 3 for the host-grant, ticket-broker, capacity, and registry helpers.
  They use the standard library only.
- npm, used once to install the Stage packages.

Stage packages, pinned by `stage/package-lock.json`:

- `ink` ^8.0.0
- `react` ^19.0.0
- `string-width` ^8.3.0
- `wrap-ansi` ^10.0.2

Optional:

- `xclip` for the local clipboard fallback. Without it, Stage uses the OSC 52
  escape.

Test-only:

- `ws` for the local `stage/tests/gateway-abort.test.mjs` suite. It is not a
  published dependency; install it with
  `npm install --no-save --no-package-lock ws` after `npm ci`.

No native build toolchain is required.

Current release: **1.23.7**

[Changelog](CHANGELOG.md) · [docs/index.md](docs/index.md) · [Getting started](docs/getting-started.md) · [Using Stage](docs/using-stage.md) · [Configuration](docs/configuration.md) · [Architecture](docs/architecture.md) · [Development](docs/development.md) · [Security](docs/security.md)

MIT. See [LICENSE](LICENSE).
