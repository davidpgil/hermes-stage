# Using Stage

Hermes Stage is one plugin-owned hosted room with multiple profiles. Profile tabs
are display lenses over the same transcript, not separate private chats.

## Room model

- `STAGE` shows the unfiltered room.
- Each profile lens filters the same room log: user messages aimed at that
  profile and that profile's own replies. Messages between other
  profiles are not shown. A bare `STAGE` message stays in `STAGE` and is not
  duplicated into profile lenses.
- The left profile rail reorders at render time: the member that spoke most
  recently is topmost. Members that have not spoken keep their frozen roster
  order behind the spoken ones; the room roster itself is never reordered.
  Sleeping profiles are hidden from the rail; a mention, `@focus`, a turn, or a
  cron wake brings the profile back.
- The active profile is a framed button: three rows tall (top border, label,
  bottom border) with a status, unread, or approval glyph at the far left, then a
  deterministic `██` avatar block, then the profile label. The whole button paints
  `#262626` with a gold border when active. Inactive buttons, scroll markers, and
  the rail column leave the background unset, so they use the same terminal
  surface as the transcript. `STAGE` is a room button at full width with no
  avatar block; a one-row spacer separates it from the profile buttons. Profile
  buttons are indented two columns and narrower, with the right edges aligned and
  buttons touching. Three columns of padding separate the rail from the
  transcript on a normal terminal.
- Clicking a rail button activates that profile. The rail scrolls in whole
  buttons with `▲` / `▼` markers when the roster is taller than the frame; STAGE
  stays fixed at the top.
- A mention and a due cron job both wake a sleeping profile. Cron wake scans every
  roster profile and wakes the profile two minutes before the due time. While a
  job is inside the lead window or still outstanding, a 10-second pending sweep
  extends the hold, so a long job or a late report does not lose its feed poll.
  The late window is bounded at 20 minutes; a two-minute grace after the job
  clears lets the report land. A profile that is focused, busy, or holds an
  approval stays awake. Mention, focus, and member-turn
  wakes have no hold and persist until Stage restarts. Sleeping is a Stage UI
  state only: the gateway and cron jobs still run for a sleeping profile.
- The composer wraps a large draft instead of clipping it. It grows to at most
  eight rows and windows around the cursor, so the character being edited is
  always visible; the transcript viewport gives up the rows instead of the
  composer overflowing. The composer, data row, and panel bar fill the body
  width. The transcript and dialogue bubbles grow with the terminal width;
  ordinary refreshes are incremental, and a resize recalculates the layout and
  redraws the frame at the new width.
- A paste of five or more lines, or 2000 or more characters, is collapsed into a
  `[[ … N lines … ]]` chip instead of filling the composer and transcript. The
  chip body is kept and sent to the model up to the room prompt cap (32K total,
  8K per message); a larger body is truncated with an explicit marker. The room
  bubble shows the compact chip. **Ctrl+P** expands the chip into editable text
  or folds the edited text back into a chip. Persisted paste bodies are bounded;
  an oversized saved body ends with an explicit truncation marker. Saved
  transcript text and parts are bounded too, and the state file is byte-budgeted.
  Pasted content is not routed as a slash command or mention; routing uses the
  visible draft. Room submissions also cap the expanded body at the prompt limit.
- A bare message in `STAGE` triggers all members when nobody is mentioned.
- A bare message in a profile lens prefixes that member's `@handle`, so only that
  member is routed.
- A bot reply containing `@name` is public and can pull that member into the next
  discussion round.
- **Peer relay display** — when a member reply addresses another member, its own
  profile lens shows a dim `💭 messaged <peers>` thought summary instead of the
  relay body. `STAGE` always keeps the full relayed message. A handle glued to
  punctuation (`@name:`, `@name.`) resolves normally.
- **Bot-to-bot DM display** — a local DM delivery is shown as a dim, centred
  `<sender> messages <recipient>` row, not the raw `Background Process Finished`
  command. The command and the private reply body are hidden.
- Member turns run through `session.create {profile}` / `prompt.submit {profile}`
  and are read with `session.resume {profile}`; the sessions are hidden from the
  session picker.
- Relaunching Stage restores the locally persisted transcript.
- Bubble headers show a local `YYYY-MM-DD HH:MM` timestamp; ambient machine rows
  with a tag append the same stamp to the tag. Completed bubbles always render
  their full frame; there is no collapse/expand toggle. Each dialogue bubble has
  a clickable `⧉` copy icon that writes its text to the clipboard (OSC 52 plus
  `xclip` when a display is available). Completed and in-progress dialogue
  bubbles share one timestamp order, so a streaming reply sits at its turn's
  timestamp rather than below newer completed messages. The transcript is a
  virtual window, not a full render of every stored bubble.
- In `STAGE`, the scrollbar is the far-right column and is clickable and
  draggable. A hierarchical year > month > day > hour timeline sits immediately
  to its left; clicking a bucket jumps the transcript to that point and selects
  the bucket: its row is highlighted and the other timeline rows dim. The wheel
  over the timeline scrolls its window. The current year and month are pinned
  at the top of the rail, so the context does not disappear when the day/hour
  window is at the bottom; the pinned header rows are clickable. A bucket click
  locks the rail in place, so its tree columns do not shift under the pointer.
  When buckets extend outside the visible rail, plain `▲`/`▼` markers show the
  overflow without a numeric count. The same right-rail layout is reserved in
  profile lens views, so switching views does not move the scrollbar column. Ordinary refreshes are
  incremental, so unchanged lines are not rewritten. Ink clears on a shrinking
  terminal or a lost row, and Stage recalculates its layout on resize, so stale
  Ink cells do not linger after a view or layout change.
- A self-improvement review summary arrives from the gateway as a `review.summary`
  frame. Stage renders it as a dim room row; the profile lens carries it when the
  summary belongs to that profile. A `skills.changed` signal refreshes an open
  profile skill catalog without adding a transcript line.

The plugin owns the round and message budget: three rounds and
`max(10, members × 3)` messages per discussion. The gateway's six-member roster cap
does not apply, and no sharding is used.

## Controls

- **Enter** sends a message. On an empty composer it activates the highlighted
  rail button when the rail cursor is not on the active lens.
- **Tab / Shift+Tab** cycles profile lenses and activates them.
- **Up/Down/Left/Right** move the rail cursor only; the active lens, transcript
  and unread state stay put until you press Enter.
- **Click** a rail button to activate it. Every row of a three-row button selects
  its profile; the `▲` / `▼` scroll markers are not clickable. Sleeping profiles
  are absent from the rail until a mention, focus, turn, or cron wake restores
  them. Each dialogue bubble's `⧉` icon copies its text to the system clipboard
  (OSC 52, plus `xclip` when an X display is available); the STAGE scrollbar is
  clickable and draggable; timeline buckets jump to their time.
- **Wheel over the rail** scrolls the profile window by one profile without
  moving the cursor. Wheel over the STAGE timeline scrolls its bucket window.
  Wheel elsewhere scrolls the transcript one line per event at rest, with the
  stock acceleration ramp on sustained native wheels, an xterm.js decay curve,
  and one-row precision mode when a modifier is held.
- **Esc** returns to `STAGE`.
- **Shift+Arrow** changes the focused profile.
- **`@focus`** opens the profile picker.
- **PgUp / PgDn** and the mouse wheel scroll the transcript in timestamp order.
- **Enter** sends; **Ctrl+J**, **Alt+Enter**, or a trailing backslash plus **Enter** inserts a newline.
- **Mouse clicks** activate rail buttons, timeline buckets, scrollbar positions,
  approval choices, and bubble copy icons. Terminal mouse tracking is on so
  clicks and drags work; native drag selection is not available.
- **`/queue <prompt>`** submits the prompt as the next turn, queued behind a live
  turn. Queue `list` / `edit` / `rm` / `move` / `clear` are not available in
  Stage; use the profile chat.
- **`/`** opens the active profile's command menu. It lists executable gateway
  commands, plugin quick rows (`/queue`, `/statusbar`, `/quit`, `/stop`), and that profile's
  skills. Selecting a skill row inserts its command into the composer; add an
  instruction and press Enter. Stage resolves the skill through the gateway and
  submits the expanded skill payload as that profile's turn. A registry command
  renders its output as a command-tagged machine row. The `STAGE` room tab does
  not load the profile menu.
- **`/statusbar [on|off|top|bottom]`** toggles or moves the focused profile's data
  row. **`/quit`** exits.
- **`/stop`** asks the gateway to stop the room's live work. In a profile lens it
  interrupts only that profile.
- **`/continue`** grants one more budget after a bounded discussion.
- **Ctrl+C** clears a non-empty draft; with an empty composer it interrupts the
  busy profile in the current lens, or exits when no profile turn is live. Sending
  text in a profile lens while that profile responds redirects the live turn with
  the typed correction.
- **Composer editing:** Ctrl+A/E (line start/end), Ctrl+U/K (kill line), Ctrl+W
  (delete word back), Alt+D (delete word forward), Alt+B/F (word navigation),
  Ctrl+Z/Y (undo/redo), Ctrl+P (expand or fold a paste chip), Home/End,
  Ctrl+Backspace/Delete, Ctrl+D (exit when empty), and Tab to accept an open
  completion row. Up/Down recall prompt history when the draft has no line to
  move to.
- **`@` context references:** `@diff`, `@staged`, `@file:`, `@folder:`, `@git:`,
  `@url:`, and `@session:` are passed unchanged to the profile turn.

## Selecting text

Terminal mouse tracking is always on so clicks reach Stage. Native terminal
drag selection is not available in this mode. Per-bubble `⧉` copy is implemented;
arbitrary app-level text selection is not.

## Mentions and alignment

Mentions are highlighted as blue text tokens only: `@name`. There is no
`@all` or `@everyone` broadcast address; a bare message in `STAGE` is the only
“everyone” path.

Stage normalizes display-name mentions to profile handles before sending, so a tab
name such as `Scout · Navigator` can be addressed as `@Scout` and arrives at the room as
`@scout`.

Bot bubbles that initiate a peer exchange are left-aligned in `STAGE`; ordinary bot
replies are right-aligned. A peer relay's thought summary is a dim centred machine
row; ambient machine notices also render as full-width centered rows with no
speaker label.

## Member sessions and context

Each member has one hidden per-room session (`Group: <room>`), so its context
survives across turns and Stage restarts. The gateway bounds each turn to the room
transcript since that member's last turn. Use `/continue` when the discussion hits
its reply/round budget.

## Approvals and recovery

Approvals are read from each member's `session.resume` snapshot: its `prompts`
table carries the gateway's generation-bound approval, including `prompt_id` and
`execution_generation`. A card answers with the canonical `approval.respond` key
set — `session_id`, `execution_generation`, `prompt_id`, `choice` — plus the
optional `profile` routing field, because
`request_id` is not a canonical key and the gateway refuses it. The generation is
coerced with `Number(...)`, so a numeric-string generation is accepted while a
missing or non-numeric one is refused. A successful answer removes the card from
the view immediately and shows a transient acknowledgement that clears after
about three seconds. The card is shown only in the lens of the member that owns
the approval; its command wraps inside the card, and its choices are clickable
while the card is open. The card's visible box is vertically centered in the
terminal: the transcript viewport above it gives up rows, and a spacer below it
keeps the composer and rail at the bottom edge. On a terminal too short for
that split, the card falls back to the bottom-of-transcript placement. A green
`!` on a rail button indicates a pending approval. Failed
and cancelled turns surface as machine notices. Use
`/stop` to interrupt the room's active member sessions.

## Startup and progress

While the gateway ticket, socket and roster settle, the frame shows the current
startup step and elapsed seconds:

```
⠋ starting room… [1/3] minting the gateway ticket · 4s
```

The steps are `[1/3]` minting the gateway ticket, `[2/3]` connecting to the
gateway, `[3/3]` seating the roster.

The dial url, protocol and ticket subprotocol prefix are learned from the
documented `gateway attach` reply and cached per profile home in the Stage state
directory. Later launches and reconnects mint only the host-scoped ticket; a
changed gateway instance falls back to the full attach path.

If the terminal instead prints `hermes: completing source-update dependencies…`
and appears to stall *before* the frame, that is Hermes' package system syncing
dependencies in front of the command, not Stage. It runs once after a plugin
change and `hermes pm install` commits that generation.

## Data row

The data row shows the focused member from the gateway's `session.info` and
`session.usage` frames and follows stock Hermes field order and disclosure gates:
status, model plus reasoning effort and fast, context usage (or a compact token
count on narrow terminals), the focus badge, the context bar and percent, session
duration, idle since the last activity, prompt cache live/cold, compressions,
cache hit, latency, token rate, active subagents, the resume hint, and dev credit
spend, followed by Stage-only queue and capacity labels. Battery, voice state,
live session count, background-process count, and the delegation HUD are stock
app-local fields that the Stage gateway payload does not carry; they are omitted
rather than fabricated. The row paints the essentials first and drops optional
tails and the right-hand title/cwd when the width cannot fit them. `/statusbar
[on|off|top|bottom]` toggles or moves it. The data row and active rail button use
a solid yellow orb while a member is busy; a queued profile uses a green spinner
and a connecting profile uses a blinking yellow orb. Awake profiles use a grey
filled orb and sleeping profiles use an empty `○`; streaming bubbles keep their
animated dots. The turn itself streams into its bubble as the gateway emits
frames — a dim reasoning line, the tool card, then the reply — and the settled
turn is read back with `session.resume`.

## Plugin-side layers

The plugin owns the room log, rounds, approvals and member activity. The layers
around it remain plugin-side:

- **Presence** — the default profile is awake; other members start asleep and wake
  on focus, mention, a member turn, or a due cron job. Awake profiles show a grey
  filled orb (`●`); a sleeping profile shows an empty `○` and dim grey text on the
  same terminal background as the rest of the UI. A
  cron-woken member sleeps again after the hold window when idle.
- **Profile feed** — public Bot Chat speech, cron reports, and background-process /
  delegation notifications are read from each profile's `state.db`. Feed polls run
  only for active profiles: the default profile, the focused profile, profiles
  visible in the rail window, and awake profiles. Sleeping profiles outside the
  window are not opened at boot; their latest public row loads on first
  activation. Member room replies are excluded because the plugin room log
  already carries them.
- **Cron** — due jobs wake their profile; reports appear through the feed. Cron
  scanning covers every roster profile, so a sleeping profile wakes when its job
  enters the lead window, regardless of visibility or focus. The gateway still
  runs the job itself.
- **Capacity** — the data row probes the focused profile's configured endpoint for
  the `cap n/n serial` label.
- **Persistence** — the local transcript is restored on restart, filtered to the
  profiles in the current roster.

The data row shows context usage, latency and token rate from the gateway's
session usage frames. Tool calls and diffs are rendered from the streamed
activity frames and the settled reply.

## Tool calls and diffs

A member turn opens its bubble on `message.start`. Reasoning (`reasoning.delta`)
renders as a dim `💭` line, tool activity (`tool.start` / `tool.complete`) as a `🔧`
card with its result, and the reply (`message.delta` / `message.complete`) completes
the same bubble. Every frame is bound by `admission_id`, so a reply to a queued
prompt is not shown in another turn. The settled turn is also read with
`session.resume`, which remains the authority for the final text and approvals.

## Terminal recovery

Stage disables mouse tracking on normal exit, Ctrl+C, signals, uncaught errors,
and unhandled rejections. If a native crash leaves the shell echoing mouse
sequences, restore it with:

```bash
printf '\033[?1006l\033[?1002l\033[?1000l'
```

See also: [Configuration](configuration.md), [Architecture](architecture.md).
