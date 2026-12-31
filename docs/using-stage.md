# Using Stage

Hermes Stage is one plugin-owned room with several profiles. Profile tabs are
lenses over the same transcript, not separate private chats.

## Room and lenses

`STAGE` shows the full room. A profile lens shows user messages addressed to that
profile and that profile's own replies; other profiles' exchanges are not shown.
A bare `STAGE` message stays in `STAGE` for routing, and its user bubble appears
in the lens of the profile that received it. A user bubble appears in every lens
it was addressed to and in `STAGE`, never in unrelated lenses. User bubbles with
no recorded targets (older persisted bare `STAGE` messages) follow the member who
spoke most recently before them; before anyone has spoken, they appear in every lens.

When a message routes to a member, its pending bubble appears immediately with
a bright `thinking…` line and animated dots, before session creation/resume or
the first token arrives. Switching to another profile does not stop that turn.
The thinking line is still there when you return, and the reply arrives on the
same turn. A failed or cancelled turn removes the pending bubble and records
the error. A reconnect, or a turn that was still open when Stage exited, keeps
the bubble with `*[interrupted]* — send the message again` so the empty frame is
not mistaken for a reply.

The left rail reorders at render time. Profiles with a landed notification float
to the top in the order those notifications arrived (newest first), including
threads that are not currently open. After that, the member that spoke most
recently is topmost. Members that have not spoken keep their frozen roster order
behind the spoken ones. The room roster itself never changes order. Opening a
thread clears its unread marker but keeps its notification rank, so the rail
does not resort when you click a profile. The rail scrolls to the first unread
block, so a notification orb stays visible even when the active thread's sub
rows would push it out of the window. The automatic startup selection is not a
read: it selects the top thread without clearing that profile's unread marker.
Every seated profile
keeps its rail button while asleep, so its lens and historical dialogue bubbles
stay visible. A sleeping or connecting profile with a notification shows the
blue unread orb rather than the muted empty-circle state; selecting it
shows that profile's history without waking it. `STAGE` shows every stored bubble.
A mention, `@focus`, a member turn, or a cron wake wakes a sleeping profile.

The active profile is a three-row framed button: top border, label, bottom
border. A status, unread, or approval glyph sits at the far left, then a
deterministic `██` avatar block, then the label. The avatar block uses the same
exact hex color as that profile's chat-bubble edge, keyed by the profile id so the
rail and the bubble cannot drift apart. The whole button paints
`#262626` with a gold border when active. Inactive buttons, scroll markers, and
the rail column leave the background unset, so they use the terminal surface.
The rail lists threads, not a STAGE tab. Escape from a profile lens returns
to the hall. Clicking a rail button opens that profile's thread. Profile
buttons indent two columns and are narrower, with aligned right
edges and touching buttons. Three columns of padding separate the rail from the
transcript on a normal terminal.

Clicking a rail button activates that profile. A solo profile button opens that
profile's lens and clears its unread marker. The rail scrolls in whole buttons
with `▲` and `▼` markers when the roster is taller than the frame.

Every profile is its own thread. The rail lists threads by notification arrival
and real speech. Machine rows and board events do not count, so opening a worker
thread does not jump that button to the top. A mention
edge (a message naming a profile outside the thread, or a member reply citing a
peer) pulls profiles into the owner's thread as a group of up to 4 that shares
one transcript; the rail renders a group thread as a one-row `group · N` header
followed by its member buttons joined in one box. Named workers who share an
open board tenant render as solo buttons with the bee glyph; clicking a worker
opens that worker's own thread. A profile with live `delegate_task` children
carries the leaf glyph and a one-row leaf sub-row for each child. The leaf is a
session under that profile, not a profile button. Clicking a leaf opens a
read-only reasoning panel sourced from the parent profile's `state.db` subagent
session. The leaf is not a prompt target; the leaf panel's composer sends a
deterministic `Steer leaf <delegation_id>/<subagent_id>: <text>` message to the
parent profile's Stage session, and the parent model must call
`delegate_task(action='steer')`. The request is indirect and not guaranteed.
A `leaves` sub-row opens a clickable panel of recent completed and failed
leaves from the durable delegation ledger. The panel title shows the count. A
`worker · <kind>` sub-row opens a read-only panel of the bee-marked profile's
worker session reasoning; the sub-row appears only for a bee-marked profile. A `↳ delegated · N` sub-row opens a read-only list of the profile's delegated
cards; selecting a card opens the per-card panel with the card id, title,
status, parent, tenant, session id, and any worker messages. An archived card
that never ran shows `session none (card archived before run)`. The row is a
card shortcut, not a chat participant. A `⏰ cron` sub-row opens a read-only
list of the profile's scheduled jobs. The header shows the job count. A manual
job is `💪 manual`; its title and prompt open when the row is selected. The
history, worker, delegated-list, and cron panels scroll with PgUp/PgDn and
Shift+Up/Down; the header shows the visible range. The delegated list reads the
live board, so it remains available while the cards exist. The leaf history
panel reads the durable delegation ledger, bounded to the recent 20 leaves.
A profile with a past worker run keeps a worker row so that reasoning panel can be opened after the run ends. A finished leaf keeps its child session so the panel can show that trace. PgUp, PgDn, Shift+Up, Shift+Down, and the wheel scroll the leaf, card, and worker transcripts by line. The wheel moves the open list or trace. Each row in that list carries a pointer, and the current row is gold. Ctrl+C leaves a clear screen and does not print Killed.
A nested leaf, whose `parent_session_id` matches another leaf's session,
is indented under that leaf; nested leaves are rare because
`delegation.max_spawn_depth` defaults to 1. A member click uses the current member order, so a
notification or speech reorder does not leave the previous occupant on that row. Solo profile buttons touch
vertically. Clicking a member button opens that member's lens in the current
thread. Clicking a solo profile button opens that profile's thread. A group
header opens the group thread. A group quiet for `HERMES_STAGE_GROUP_QUIET_MS` archives and its members return
to their own threads. A pending member turn blocks the dissolve until it settles.
The shared transcript and dialogue are merged into each leaving member's solo
thread, limited to the conversation addressed to that member and its own replies,
including the message that pulled it in. The merge uses the address filter, not
the join cursor, so the pull-in message is not dropped. The member's next prompt
includes that conversation. Each thread keeps its own transcript, cursors,
and summary head in its own state file (`hermes-stage-room-<thread id>.json`).
Switching threads reuses the open gateway connection. `hermes-stage --activity`
shows the all-profile activity panel.

A mention and a due cron job both wake a sleeping profile. Cron wake scans every roster profile and wakes a profile two minutes before that profile's job is due. While a job
is inside the lead window or still outstanding, a 10-second pending sweep extends
the hold, so a long job or a late report does not lose its feed poll. Stage
bounds the late window at 20 minutes. A two-minute grace after the job clears lets
the report land. Focused, busy, and approval-holding profiles stay awake. Mention,
focus, and member-turn wakes have no hold and persist until Stage restarts.
Sleeping is a UI state only. The gateway and cron jobs still run.

Unread markers persist in a global `state/hermes-stage-unread.json`, so a
profile's unread marker survives a Stage restart and thread switches until you
open that profile's thread. The rail reads the global markers and notification
times, so a notification in an inactive thread still floats to the top in
received order. The notification rank is seeded from those persisted markers at
launch; opening a thread clears the marker without changing the rank. A
member reply that finishes after Stage closes is recovered from the hidden
`Group: <room> · <launch>` session on relaunch and fills the interrupted bubble.

## Composer

The composer wraps a large draft instead of clipping it. It grows to at most
eight rows and windows around the cursor, so the character being edited stays
visible. The transcript viewport gives up the rows. The composer, data row, and
panel bar fill the body width. The transcript and dialogue bubbles grow with the
terminal width. Ordinary refreshes are incremental; a resize recalculates the
layout and redraws only the changed frame lines.

A paste of five or more lines, or 2000 or more characters, becomes a
`[[ … N lines … ]]` chip. Stage keeps the body and sends it to the model up to
the room prompt cap of 32K total and 8K per message. A larger body is truncated
with an explicit marker. The room bubble shows the compact chip. **Ctrl+P** expands the
chip into editable text or folds the edited text back into a chip. Persisted
paste bodies are bounded, and an oversized saved body ends with a truncation
marker. Saved transcript text and parts are bounded, and the state file has a
byte budget.

Pasted content is not routed as a slash command or mention. Routing uses the
visible draft. Room submissions also cap the expanded body at the prompt limit.

## Messages and mentions

A bare message in `STAGE` goes to the member who spoke last; before anyone has
spoken, it goes to the default profile. A bare message in a profile lens is
prefixed with that member's `@handle`, so only that member is routed.

Any `@name` anywhere in a user message addresses that member. One or more
resolved handles route the message only to those profiles; a message with no
resolved handle goes to the last speaker (default before anyone has spoken).
Display names are normalized to profile handles before sending. There is no
broadcast address. A member reply cites a peer only when it starts with that
peer's `@handle`.
Mentions are highlighted in blue as `@name` tokens only. A bot reply that starts
with `@name` is public and can pull that member into the next discussion round. A
handle glued to punctuation (`@name:`, `@name.`) resolves normally.

When a member reply leads with another member's handle, the sender's profile lens
still shows the full reply body. `STAGE` shows the same body. The leading mention
pulls that member into the next discussion round.

A local bot-to-bot DM appears as a dim, centered
`<sender> messages <recipient>` row, not the raw `Background Process Finished`
command. The command and private reply body are hidden.

Each member has one hidden per-launch session (`Group: <room> · <launch>`). A
launch-unique title makes `session.create` mint a session under the current config
rather than reuse an older session with frozen launch credentials. While that
session lives, it keeps prior prompts, so Stage sends only the room dialogue since
the member's last turn: user messages and other members' replies, oldest first,
bounded to 32K total and 8K per message with an explicit truncation marker. The
first prompt after a relaunch is seeded from the persisted dialogue recap. Hidden
launch sessions are created new, so persisted cursors do not suppress that recap;
gateway session continuity is not provided in 1.0. Room dialogue is public
by design, including user messages routed to a single lens; machine rows, peer-DM
bodies, process or cron output, command output, review summaries, and approval rows
never enter another member's prompt. Use `/continue` when a discussion hits its
reply or round budget.

## Keys and mouse

- **Enter** sends. On an empty composer it activates the highlighted rail button
  when the rail cursor is not on the active lens.
- **Tab / Shift+Tab** cycles and activates profile lenses.
- **Up/Down/Left/Right** move the rail cursor without changing the active lens.
  The transcript and unread state stay put until you press Enter. Up and Down in
  the composer follow Composer editing.
- **Click** a rail button to activate it. Every row of a three-row button selects
  its profile; the `▲` and `▼` markers are not clickable.
- **Esc** returns to `STAGE`. **Shift+Arrow** changes the focused profile.
  **`@focus`** opens the profile picker.
- **PgUp / PgDn** scroll the transcript by half a viewport, matching stock
  Hermes.
- **Over the rail**, the wheel scrolls the profile window by one profile without
  moving the cursor. **Over the STAGE timeline**, it scrolls the timeline window.
  Elsewhere, the wheel moves three rows per event at rest by default
  (`HERMES_STAGE_SCROLL_SPEED` overrides it), accelerates with the frequency of
  scroll events over a 120 ms window, uses an xterm.js decay curve, and drops to
  one row per frame when a modifier is held.
- **F5** or **Ctrl+R** force a one-off full repaint of the Ink frame.
- **Ctrl+J**, **Alt+Enter**, or a trailing backslash plus **Enter** inserts a
  newline.
- **Ctrl+C** clears a non-empty draft. With an empty composer it interrupts the
  busy profile in the current lens, or exits when no profile turn is live.
- Sending text in a profile lens while that profile responds redirects the live
  turn with the correction.
- **Composer editing:** Ctrl+A/E moves to line start or end, Ctrl+U/K kills a
  line, Ctrl+W deletes a word back, Alt+D deletes a word forward, Alt+B/F moves
  by word, Ctrl+Z/Y undoes or redoes, Ctrl+P toggles a paste chip, Home/End jumps
  to a line edge, Ctrl+Backspace/Delete deletes a word, Ctrl+D exits when empty,
  and Tab accepts an open completion row. Up/Down recall prompt history when the
  draft has no line to move.
- **`/queue <prompt>`** submits the prompt as the next turn, queued behind a
  live turn. Queue `list`, `edit`, `rm`, `move`, and `clear` are not available
  in Stage; use the profile chat.
- **`/`** opens the command menu for the focused profile: executable gateway
  commands, Stage rows (`/queue`, `/statusbar`, `/quit`, `/exit`, `/stop`, `/stage swarm`),
  client-run rows (`/paste`, `/image`, `/copy`), and that profile's skills.
  STAGE uses the focused profile; a lens uses that member. Selecting a skill
  row inserts its command; add an instruction and press Enter. Stage resolves
  the skill through the gateway and submits the expanded payload as that
  profile's turn. When `slash.exec` refuses a skill or dispatchable built-in,
  Stage retries through `command.dispatch`. Stage also runs the stock composer
  commands the gateway refuses as `slash.exec`: `/new`, `/history`, `/save`,
  `/retry`, `/undo`, `/steer`, `/compress`, `/model`, `/config`, `/rollback`,
  `/agents`, `/bg`, `/btw`, `/branch`, `/timestamps`, `/reload`, `/resume`,
  `/cron`, `/compact`, and `/backup` (plus aliases `/reset`, `/clear`,
  `/redraw`, `/tasks`, `/fork`, `/ts`, `/s`). `/cron` lists that profile's jobs; it does not add or delete
  them. If the last member submit failed, `/retry` re-submits that payload
  instead of rewinding the last agent turn. The failed warning row is also
  clickable.
  Client-only pickers such as `/palette` stay hidden. A registry command
  renders its output as a command-tagged machine row.
- **`/paste`** attaches the host clipboard image to the focused profile's next
  turn. **`/image <path>`** attaches a local image file the same way. A queued
  image shows a badge above the composer and is sent with that profile's next
  message. **`/copy [N]`** copies the profile's most recent reply (or the Nth
  most recent) to the clipboard.
- **`/statusbar [on|off|top|bottom]`** toggles or moves the focused data row.
  **`/quit`** and **`/exit`** exit and drop the gateway socket at once. Ctrl+C does the same after restoring the terminal. Typing `/` in STAGE lists the focused profile's catalog
  plus Stage-local commands, without switching to a profile lens.
- **`/stage rooms`** lists the registry rooms with their member counts;
  **`/stage rooms <id>`** switches the active room.
  **`/stage compact`** folds the room state head now. **`/stage swarm`**
  reminds that named workers go on the board and the coordinator synthesizes in Stage.
  A long or stepped STAGE message also offers that. The launcher flags
  `hermes-stage --prompt-size` and `hermes-stage --board` show the prompt-size
  and room-tagged board panels. **`/board comment <task_id> <text>`** asks the
  coordinator profile to call the `stage_comment` plugin-host tool, which
  dispatches `kanban_comment`; the plugin never writes the board itself.
- **`/stop`** asks the gateway to stop the room's live work. In a profile lens it
  interrupts only that profile. **`/continue`** grants one more budget after a
  bounded discussion.
- **`@`** opens context completions for the current token, including in the
  middle of a line. Stage-only `@mention` and `@focus` stay at the top. Stock
  refs (`@diff`, `@staged`, `@file:`, `@folder:`, `@git:`, `@url:`, `@session:`)
  complete through the gateway; `@file:` and `@folder:` list paths, and
  `@session:` also lists stored sessions. Path-like words (`./`, `~/`) complete
  the same way. Accepting a directory keeps the menu open. The refs themselves
  are passed to the profile turn unchanged.

## Copy, timeline, and scrollbar

Completed bubbles always render their full frame. There is no collapse toggle.
Each dialogue bubble has a clickable `❐` icon, padded to four columns, that writes its text to the
clipboard using OSC 52, plus `xclip` when a display is available. The hit box is
larger than the glyph. A successful
copy briefly changes the icon to a checked `☑` box, then restores it; no notice
row appears for a successful copy. A failed copy leaves the icon unchanged and
reports `copy failed`. The transcript is a virtual window, not a full render of
every stored bubble.

In `STAGE`, the scrollbar is a three-column far-right track and is clickable and draggable.
Each track segment takes the avatar color of the profile that dominates that
part of the transcript, and the thumb is a thicker white block. Clicking a
colored segment jumps to that profile's latest bubble. No avatar color is white,
so the thumb stays distinct from the rail segments. A year, month, and day tree
sits immediately to its left. The selected year
expands its months, the selected month expands its days, and unselected branches
stay collapsed. Clicking a year or month selects and expands it; clicking a day
jumps the transcript to the first bubble on that date. Every date with a bubble
is available as a day row; there is no hourly level. The wheel over the timeline
scrolls the tree window. Plain `▲` and `▼` markers show overflow beyond the
visible rail.

The same right-rail layout is reserved in profile lenses, so the scrollbar column
does not move when switching views. The transcript viewport clips horizontal
overflow, so a wide character in a bubble header cannot push the timeline or
scrollbar. Bubble headers and the status board do not carry a profile icon; the rail
uses the profile's colour block. Ordinary refreshes are incremental. Ink
clears on a shrinking terminal or a lost row, and Stage recalculates on resize.

## Approvals

Approvals come from each member's `session.resume` snapshot. Its `prompts` table
carries `prompt_id` and `execution_generation`. A card answers with the canonical
`approval.respond` keys: `session_id`, `execution_generation`, `prompt_id`, and
`choice`, plus the optional `profile` routing field. `request_id` is not a
canonical key and the gateway refuses it. The generation is coerced with
`Number(...)`, so a numeric string works and a missing or non-numeric value is
refused.

A successful answer removes the card immediately and shows a short
acknowledgement that clears after about three seconds. The card appears only in
the lens of the member that owns the approval. Its command wraps, and its choices
are clickable while the card is open. The card is centered vertically: the
transcript viewport gives up rows above it, and a spacer below keeps the composer
and rail at the bottom. On a terminal too short for that split, the card falls
back to the bottom-of-transcript placement. A green `?` on a rail button marks a
pending approval on any thread, including one you are not viewing. Failed and cancelled turns appear as machine notices.

## Data row and status

The data row follows the focused member from `session.info` and `session.usage`.
It uses stock Hermes field order and disclosure gates: status, model plus
reasoning effort and fast, context usage (or a compact token count on narrow
terminals), the focus badge, the context bar and percent, session duration, idle
since last activity, prompt cache live or cold, compressions, cache hit, latency,
token rate, active subagents, the resume hint, and credit spend. Stage-only queue
and capacity labels follow.

Battery, voice state, live session count, background-process count, and the
delegation HUD are stock app-local fields that the Stage gateway payload does not
carry. They are omitted rather than fabricated. The row paints essentials first
and drops optional tails and the right-hand title or cwd when the width cannot
fit them.

The data row and the rail button share one mark. Highest first: a green `?` for
an approval, a blue filled circle for a finished unread reply, a bee or leaf for
swarm and delegation work, red braille while stopping, green braille while
streaming, yellow braille while queued, grey braille while waiting, a red circle
for a finished error, a blinking yellow circle while connecting, a hollow grey
circle while asleep, and a filled grey circle while awake and idle. A bee or
leaf owns the slot; the profile name takes the turn color and the avatar block
stays the profile color. The blue circle is raised when a turn settles, cleared
when a new turn starts, and cleared again when you click that profile. Streaming
bubbles keep their animated dots. A dispatched Kanban worker shows a bee, and a
delegated child shows a leaf, on its rail button while the card is open. The
worker stays awake while that card is open. Claimed, spawned, and completed
board events land in that worker's thread as dim `⚙ kanban` rows. Heartbeat
events stay off the transcript.

## Feed and cron

The plugin owns the room log, rounds, approvals, and member activity. The layers
around it stay plugin-side.

- **Presence:** the default profile is awake. Other members start asleep and wake
  on focus, mention, a member turn, or a due cron job. A cron-woken member sleeps
  again after its hold window when idle.
- **Profile feed:** public Bot Chat speech, cron reports, and background or
  delegation notifications are read from each profile's `state.db`. A
  crew-sized roster polls every profile; above the all-profile threshold, polls fall back to
  the default, focused, visible, and awake profiles. A persisted cursor more
  than 24 hours behind a profile's latest public row is reseeded to that row's
  tail instead of replaying the backlog. A feed bubble is stored in the thread
  that owns the profile (its group thread if grouped, else its solo thread), so
  a notification always has a stored message even when another thread is open.
  Opening a profile lens polls that profile immediately instead of waiting for
  the next interval. Member room replies are excluded because the room log
  carries them.
- **Cron:** due jobs wake their profile, and reports appear through the feed.
  Cron scans every roster profile, so a sleeping profile wakes when its job enters
  the lead window regardless of visibility or focus. The gateway runs the job.
  The profile's `⏰ cron` row opens a read-only list of its scheduled jobs.
  The header shows the count. Up and Down move the row. Enter opens it. A manual job is labeled `💪 manual` until it is opened.
- **Capacity:** the data row probes the focused profile's configured endpoint for
  the `cap n/n serial` label.
- **Persistence:** the local transcript, bounded dialogue recap, and member
  cursors are restored on restart and filtered to the profiles in the current
  roster. The first member prompt after relaunch is seeded from the restored
  dialogue; hidden gateway sessions are created new.

## Tool calls and diffs

A member turn opens its bubble on `message.start`. Reasoning
(`reasoning.delta`) renders as a dim `💭` line. Tool activity
(`tool.start` and `tool.complete`) renders as a `🔧` card with its result.
Tool-call headers and summaries use the fixed gray `#8A8F98`. The reply
(`message.delta` and `message.complete`) completes the same bubble. Every frame
is bound by `admission_id`, so a reply to a queued prompt is not shown in another
turn. The settled turn is also read with `session.resume`, which remains the
authority for final text and approvals.

## Startup

The title screen paints immediately, with an MIT-licensed ASCII galaxy above the
`HERMES-STAGE` wordmark and a `HOW TO USE` box capped to the logotype width: 4
columns when they fit inside it, else 3, then 2 truncated columns, then 1. When
the block-letter logotype fits, the galaxy is stretched to the logotype width so
the two share one column; the title screen centres that column (galaxy,
logotype, help box, and `PRESS SPACE TO BEGIN`) in the full terminal width.
Narrow terminals keep the native galaxy width, cropped when needed, centred with
the `HERMES-STAGE` text fallback. The galaxy frame is the `galaxy` piece by
@bas3line at ascii.rest. While the gateway connects the hint reads
`CONNECTING…`; when the room is online it reads `PRESS SPACE TO BEGIN`. Space
during connect enters the room as soon as it is ready.

A reconnect after the title is dismissed shows a short spinner instead of
redrawing the galaxy:

```text
⠋ Starting room (1/3): minting the gateway ticket. 4s
```

The steps are `(1/3)` minting the gateway ticket, `(2/3)` connecting to the
gateway, and `(3/3)` seating the profiles.

The dial URL, protocol, and ticket subprotocol prefix come from the documented
`gateway attach` reply and are cached per profile home in the Stage state
directory. Later launches and reconnects mint only the host-scoped ticket. A
changed gateway instance falls back to the full attach path.

If the terminal prints `hermes: completing source-update dependencies…` and
stalls before the frame, that is Hermes' package system syncing dependencies in
front of the command, not Stage. It runs once after a plugin change, and
`hermes pm install` commits that generation.

## Terminal recovery

Stage disables mouse tracking on normal exit, Ctrl+C, signals, uncaught errors,
and unhandled rejections. If a native crash leaves the shell echoing mouse
sequences, restore it with:

```sh
printf '\033[?1006l\033[?1002l\033[?1000l'
```

See also: [Configuration](configuration.md), [Architecture](architecture.md).
