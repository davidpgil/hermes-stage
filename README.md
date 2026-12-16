# Hermes Stage

Hermes Stage is a terminal-based, multi-profile bot room for Hermes Agent. Running
`hermes stage` opens one shared transcript in a **plugin-owned hosted room**: the
`STAGE` view shows the full room, while each profile is a lens over the same
conversation. A profile lens shows only user messages aimed at that profile and
that profile's own replies; a bare `STAGE` message stays in `STAGE`.

The room is owned by the plugin. It does not use the gateway's `groups.*` room,
so the gateway's six-member roster cap does not apply, and there is no sharding.
One host-scoped gateway connection serves every profile the gateway serves; the
plugin creates a member session with `session.create {profile}`, submits turns
with `prompt.submit {profile}`, and reads replies with `session.resume {profile}`.
The room log, rounds, budget, presence, and approvals live in the plugin.

Messages are public room messages. Address one profile with `@name`; there is no
broadcast address. When a member reply relays to peers, its profile lens shows a
dim `💭 messaged <peers>` thought summary instead of the peer body. `STAGE` always
keeps the full relayed message. Profile lenses do not show messages between other
profiles.

A local bot-to-bot DM delivery (`message_agent` / `bots/dm_delivery.py`) is shown as
a dim, centred `<sender> messages <recipient>` row instead of the raw background
command, and the private reply body is not mirrored into Stage.

## What it gives you

- One plugin-owned room for any roster size instead of one session per profile.
- A left profile rail of framed three-row buttons acts as display lenses over the
  same transcript; clicking a button selects and highlights that profile. Only
  awake profiles (or a profile just named with `@name`) get a tab; a sleeping
  profile is hidden until it is woken by mention, focus, a turn, or cron. The
  status glyph sits before the colored avatar block. `STAGE` is a full-width room
  button with no avatar block and a one-row spacer below it; each profile button
  is indented and narrower, with the right edges aligned and buttons touching
  each other. Three columns of padding separate the rail from the transcript on a
  normal terminal. Inactive rail cells use that same terminal background; only
  the active button paints `#262626`. The mouse wheel scrolls the rail when the
  pointer is over it.
- Member sessions created per profile on demand, titled `Group: <room>`, hidden
  from the session picker.
- Local transcript persistence across Stage restarts. Saved text, parts, and paste
  bodies are bounded, and the state file is byte-budgeted.
- Large pastes collapse to a `[[ … N lines … ]]` chip in the composer (five or
  more lines, or 2000 or more characters), so a long paste no longer fills the
  draft or the transcript. The chip body is sent to the model up to the room
  prompt cap (32K total, 8K per message); a larger body is truncated with an
  explicit marker. The submitted room body is capped at the same prompt limit. The room
  bubble keeps the compact chip; **Ctrl+P** expands or folds it.
- Completed transcript bubbles always show their full frame. There is no
  collapse/expand toggle, but each dialogue bubble has a clickable `⧉` copy icon
  that writes its text to the system clipboard (via OSC 52 and `xclip` when a
  display is available). The visible transcript is a virtual window ordered by
  bubble timestamp; in-progress replies share that same chronological order.
  The `STAGE` view adds a hierarchical year/month/day/hour timeline immediately
  left of the far-right scrollbar; clicking a timeline bucket jumps to that
  point and highlights the selected row while dimming the rest. The timeline rail stays fixed after a bucket click; the wheel over it
  scrolls its window. The same right-rail layout is reserved in profile lens
  views so the scrollbar column does not move when switching between STAGE and a
  lens.
- Approvals surfaced as in-room cards and answered with `approval.respond`; the
  card is vertically centered in the terminal.
- Profile-scoped `/` menu: each rail button lists executable gateway commands,
  plugin quick rows, and that profile's skills. A selected skill loads through
  the gateway as a single-member turn; a registry command output renders as a
  command-tagged machine row. A `skills.changed` gateway signal refreshes the
  open catalog.
- Self-improvement review summaries from the gateway's `review.summary` frame are
  shown as dim room rows, so newly learned or updated skills and memories are not
  lost to a transient status flash.
- Sending a message while a profile is responding redirects that live turn with the
  typed correction; Ctrl+C clears a draft, interrupts a busy profile, or exits.
- Sleep/awake presence: the default profile is awake; other members start dim and
  wake on focus, mention, a member turn, or a due cron job. A cron-woken profile
  stays awake while its job is outstanding and through a short report grace;
  focused, busy, and approval-holding profiles also stay awake. A cron
  wake sleeps after its hold when idle.
- The profile feed: public Bot Chat speech, cron reports, and background-process /
  delegation notifications mirrored from each profile's `state.db`. Feed polls
  run only for active profiles (default, focused, visible in the rail, or awake),
  so a large roster does not open every profile store at boot. Cron wake still
  scans every roster profile so sleeping profiles wake. A local bot-to-bot DM is
  reduced to a dim `<sender> messages <recipient>` line instead of its raw
  background command.
- A focused data row for the active profile, fed by the gateway's `session.info`
  and `session.usage` frames: stock order for model and effort, context usage,
  context bar, session duration, idle since, prompt cache state, compressions,
  cache hit, latency, token rate, subagents, resume hint, and credit spend, then
  Stage-only queue and capacity labels. The row is width-gated and
  `/statusbar [on|off|top|bottom]` controls its placement. The brain's
  `cap n/n serial` label comes from a profile-scoped broker using the profile's
  own scoped credential (no credential enters Stage).
- Rounds and a reply budget that scales with the seated roster.
- Live turn feedback: reasoning, tool calls and their output stream into the
  member's bubble as the gateway emits them, ending with the settled reply.
- Boot progress: while the gateway ticket, socket and roster settle, the frame
  shows the current startup step and elapsed seconds.
- Fast restarts: the gateway dial target is reused after the first successful
  attach, so later launches mint only the host-scoped ticket.
- `/stop` cancels the discussion and interrupts active member sessions; `/continue` resumes a bounded discussion with a fresh budget.
- `/statusbar [on|off|top|bottom]` toggles or moves the data row; `/quit` exits.
- Stock composer keymap: Ctrl+A/E, Ctrl+U/K, Ctrl+W, Alt+D, Alt+B/F, Ctrl+Z/Y,
  Ctrl+P (paste-chip toggle), Home/End, Ctrl+Backspace/Delete, Ctrl+D, and
  Tab-to-accept. Up/Down recall prompt history when the draft has no line to move.
- The composer wraps a large draft across terminal rows and keeps the cursor row
  and its cursor cell visible (up to eight rows). The composer, data row, and panel
  bar fill the body width; the body includes the right rail and the transcript is
  the body minus that rail. The transcript and dialogue bubbles grow with the
  terminal. Ordinary refreshes are incremental, so only changed lines are
  repainted; a resize recalculates the layout and redraws the frame at the new
  width. The transcript's virtual-window heights use the same wrap rule as the
  renderer, including done bubbles with diffs, so scrolling cannot clip a bubble
  frame.
- `@` context references: `@diff`, `@staged`, `@file:`, `@folder:`, `@git:`,
  `@url:`, and `@session:`.
- Failures are surfaced as notices instead of silently swallowed.
- A configurable roster of Hermes profiles.

## Requirements

- Hermes Agent whose gateway serves the profiles in the roster. Stage mints a
  host-scoped ticket through the documented `hermes gateway attach` and
  `hermes gateway tickets` CLI; no `groups.*` methods are required.
- A gateway that serves all roster profiles (the normal multiplex gateway).
- **Node 22.5+** on `PATH` (Node 26 tested).
- The `hermes` CLI on `PATH` (or point `HERMES_STAGE_HERMES_BIN` at it):
  `stage/host-grant.py` mints the ticket through it.
- The Stage dependencies `ink`, `react`, `string-width`, and `wrap-ansi` installed once with npm.
- Each non-default profile must be served by that gateway.

## Install

From a local checkout:

```sh
cd ~/.hermes/plugins/hermes-stage/stage
npm install --no-audit --no-fund
cd ~/.hermes/plugins/hermes-stage
hermes plugins enable hermes-stage
```

## Quick start

```sh
hermes stage
```

For a faster launch that skips the Hermes CLI plugin loader:

```sh
~/.hermes/plugins/hermes-stage/scripts/hermes-stage --profile default
```

Profile plugins remain available through the gateway; the launcher skips only the
CLI-side plugin loader and command registration. Use `--profile <name>` for a
named profile, or omit it to use the current `HERMES_STAGE_HOME`/`HERMES_HOME`.

On plugin-host installs, the registry may skip `ctx.register_cli_command()`, so
`hermes stage` can be absent from the CLI parser. Use `scripts/hermes-stage` in
that case.

The default profile is always first. Other profiles are included from
`profiles.list`; no profile names are hardcoded.

To limit or order the roster:

```sh
HERMES_STAGE_PROFILES=default,profile-a,profile-b hermes stage
```

Use `HERMES_STAGE_PROFILES=all` for the full roster.

## Using the room

- Type a message and press **Enter**. Stage sends it into the plugin room.
- A bare message in `STAGE` triggers all members when nobody is mentioned.
- A bare message in a profile lens prefixes that member's `@handle`, so only that
  member is routed and the message appears in that profile's lens, not the other
  profile lenses.
- A bare message in `STAGE` stays in `STAGE`; it is not duplicated into every
  profile lens.
- `@name` routes the message through the plugin room's member handles. Display names
  are normalized to profile handles before sending. There is no broadcast address.
- **Tab / Shift+Tab** cycles profile lenses and activates them.
- **Up/Down/Left/Right** move the rail cursor without changing the active lens or
  clearing unread. **Enter** on an empty composer activates the highlighted
  profile button.
- **Click** a rail button to activate it. Sleeping profiles are not in the rail;
  use `@name`, the `@focus` picker, or a cron wake to bring one back. Each
  dialogue bubble's `⧉` icon copies that bubble's text. The transcript scrollbar
  is clickable and draggable; the STAGE timeline buckets are clickable.
- **Esc** returns to the `STAGE` room.
- **Shift+Arrow** changes the focused profile.
- **`@focus`** opens the profile picker.
- **PgUp / PgDn** and the mouse wheel scroll the transcript. The wheel moves one
  line per event at rest and accelerates on sustained native wheels (with a
  decay curve for xterm.js hosts); a modifier-held wheel is precision mode at one
  row per frame. Over the profile rail it scrolls the rail; over the STAGE
  timeline it scrolls the timeline window. The visible transcript is a virtual
  window ordered by each bubble's stored timestamp; streaming replies are ordered
  by their turn timestamp, not pinned to the bottom.
- **Enter** sends; **Ctrl+J**, **Alt+Enter**, or a trailing backslash plus **Enter** inserts a newline.
- **Mouse clicks** activate rail buttons, timeline buckets, scrollbar positions,
  approval choices, and bubble copy icons. Terminal mouse tracking is on so
  clicks and drags work; native terminal drag selection is not available.
- **`/`** opens the active profile's command menu. It lists executable gateway
  commands, plugin quick rows, Stage-local rows, and that profile's skills.
  Select a skill row, add an instruction if needed, and press Enter to load it
  through the gateway. A registry command renders its output as a
  command-tagged machine row. `/queue <prompt>` submits the prompt as the next
  turn (queued behind a live turn); queue list/edit/rm/move/clear remain
  profile-chat-only.
- **`/statusbar [on|off|top|bottom]`** toggles or moves the data row. **`/quit`**
  exits.
- **`/stop`** cancels the discussion and interrupts the room's active member sessions. In a profile lens it
  interrupts only that profile.
- **`/continue`** resumes a bounded discussion with a fresh budget.
- **Ctrl+C** clears a non-empty draft; with an empty composer it interrupts the
  busy profile in the current lens, or exits when no profile turn is live. Sending
  text in a profile lens while that profile responds redirects its live turn.
  Ink's default Ctrl+C exit is disabled so Stage owns this clear/interrupt/exit path.
- **Composer editing:** Ctrl+A/E, Ctrl+U/K, Ctrl+W, Alt+D, Alt+B/F, Ctrl+Z/Y,
  Ctrl+P (expand or fold a paste chip), Home/End, Ctrl+Backspace/Delete, Ctrl+D,
  and Tab to accept an open completion row. Up/Down recall prompt history when
  the draft has no line to move. A draft longer than the terminal width wraps into rows; the
  composer grows to at most eight rows and scrolls its window so the cursor
  being edited stays visible.
- **`@` references:** `@diff`, `@staged`, `@file:`, `@folder:`, `@git:`, `@url:`,
  and `@session:` are passed unchanged to the profile turn.

Approval cards are shown only in the lens of the member that owns the approval.
They use number keys, Up/Down plus Enter, Esc to deny, and clickable choices when
mouse tracking is on. The command wraps inside the card instead of being cut off.
The card's box is vertically centered; the transcript above gives up rows and a
spacer below keeps the bottom chrome in place. A green `!` on a rail button means
that member has a pending approval.

Bubble headers carry a local `YYYY-MM-DD HH:MM` timestamp; ambient machine rows
also carry the stamp. The data row and active rail button show a
solid yellow orb while a member is busy. A queued profile uses the animated
spinner in green; a connecting profile uses a blinking yellow orb.
Streaming bubbles keep their animated dots.

## Polling and streaming

The plugin room pushes newly appended events to the UI; bursts are batched into
one poll per ~60 ms, and a slow 15 s poll remains a backstop. Member turns stream into their bubble as the
gateway emits them: a dim `💭` reasoning line, the `🔧` tool card, then the final
reply. Each frame is bound by its `admission_id`, so a reply to one queued prompt
cannot be attributed to another member turn on the same profile session. A member
that passes renders a visible `(pass)` marker instead of vanishing; a tool-only
turn keeps its bubble.

The default turn deadline is 30 minutes and can be changed with
`HERMES_STAGE_TURN_TIMEOUT_MS`; on timeout the member session is interrupted and
the turn fails with the configured duration. `HERMES_STAGE_RPC_INFLIGHT` caps
concurrent JSON-RPC calls on the host connection (default 8); a dropped socket
reconnects with exponential backoff.

## Startup

Stage paints a boot frame while it starts. It shows the current step and elapsed
seconds:

```
⠋ starting room… [1/3] minting the gateway ticket · 4s
```

The steps are `[1/3]` minting the gateway ticket, `[2/3]` connecting to the
gateway, and `[3/3]` seating the roster.

The dial url, protocol and ticket subprotocol prefix are learned from the
documented `gateway attach` reply and cached per profile home in the Stage state
directory (`hermes-stage-grants.json`). Later launches and reconnects mint only the
host-scoped ticket; a gateway restart (changed instance) falls back to the full
attach path.

The first launch also spawns `stage/ticket-broker.py`, a warm broker that keeps
one `hermes gateway tickets --serve` process alive for the profile home. Later
launches get a fresh ticket over the broker's owner-only Unix socket in
milliseconds instead of paying the Hermes CLI plugin loader again. The broker
restarts its `tickets --serve` child once when the gateway refuses a ticket, so a
gateway restart does not leave a stale child holding the lock. It exits after an
hour without requests; tickets are credentials and are never logged or written to
disk.

The launcher line before Stage paints (`hermes: completing source-update
dependencies…`) belongs to Hermes' package system, not Stage. Editing plugin files
changes PM's plugin input stamp, so the first launch after a plugin update can run
a dependency sync; `hermes pm install` commits that generation once and the sync
stops.

## Discussion limits

The plugin owns the discussion policy. It runs up to three rounds and uses a
message budget of `max(10, members × 3)`, so a full round of the seated roster fits.
There is no gateway `hosted_rooms` configuration and no six-member roster cap.

## Terminal recovery

Stage disables mouse tracking on normal exit, Ctrl+C, signals, uncaught errors,
and unhandled rejections. If a native crash (for example a Node heap abort) leaves
the shell echoing SGR mouse fragments, restore the terminal with:

```bash
printf '\033[?1006l\033[?1002l\033[?1000l'
```

## Documentation

- [Documentation home](docs/index.md)
- [Getting started](docs/getting-started.md)
- [Using Stage](docs/using-stage.md)
- [Configuration](docs/configuration.md)
- [Architecture](docs/architecture.md)
- [Development](docs/development.md)
- [Security and disclosures](docs/security.md)
- [Changelog](CHANGELOG.md) — release history.

## Version

Current release: **0.99.0**

## License

MIT. See [LICENSE](LICENSE).
