# Using Stage

Hermes Stage is one plugin-owned hosted room with multiple profiles. Profile tabs
are display lenses over the same transcript, not separate private chats.

## Room model

- `STAGE` shows the unfiltered room.
- Each profile tab filters the same room log to that profile's lens: user messages
  aimed at that profile and that profile's own replies. Messages between other
  profiles are not shown. A bare `STAGE` message stays in `STAGE` and is not
  duplicated into profile tabs.
- Profile tabs reorder at render time: the member that spoke most recently is
  leftmost. Members that have not spoken keep their frozen roster order behind the
  spoken ones; the room roster itself is never reordered.
- The selected profile tab is highlighted with a background one shade brighter than
  the tab row. The `STAGE` row is clickable as well as selectable by keyboard.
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
  their full frame; there is no collapse/expand toggle. Completed and in-progress
  dialogue bubbles share one timestamp order, so a streaming reply sits at its
  turn's timestamp rather than below newer completed messages.
- A self-improvement review summary arrives from the gateway as a `review.summary`
  frame. Stage renders it as a dim room row; the profile lens carries it when the
  summary belongs to that profile. A `skills.changed` signal refreshes an open
  profile skill catalog without adding a transcript line.

The plugin owns the round and message budget: three rounds and
`max(10, members × 3)` messages per discussion. The gateway's six-member roster cap
does not apply, and no sharding is used.

## Controls

- **Enter** sends a message. On an empty composer it opens the highlighted tab
  when the tab cursor is not on the active lens.
- **Tab / Shift+Tab** cycles profile lenses and activates them.
- **Up/Down/Left/Right** move the tab cursor only; the active lens, transcript and
  unread state stay put until you press Enter.
- **Click** a profile tab, or the `STAGE` row, to activate it. When the profile
  tab row overflows, click the `‹` / `›` arrows to scroll the row one profile at
  a time without changing the active lens.
- **Esc** returns to `STAGE`.
- **Shift+Arrow** changes the focused profile.
- **`@focus`** opens the profile picker.
- **PgUp / PgDn** and the mouse wheel scroll the transcript in timestamp order.
- **Enter** sends; **Ctrl+J**, **Alt+Enter**, or a trailing backslash plus **Enter** inserts a newline.
- **Mouse clicks** activate profile tabs, the `STAGE` row and approval choices.
- **Text selection:** native drag selection is not available while mouse tracking
  is on; app-level selection and copy are planned but not implemented.
- **`/`** opens the active profile tab's skill library. Select a skill row to
  insert its command into the composer; add an instruction and press Enter.
  Stage resolves the skill through the gateway and submits the expanded skill
  payload as that profile's turn. The `STAGE` room tab does not load skills.
- **`/stop`** asks the gateway to stop the room's live work. In a profile lens it
  interrupts only that profile.
- **`/continue`** grants one more budget after a bounded discussion.
- **Ctrl+C** clears a non-empty draft; with an empty composer it interrupts the
  busy profile in the current lens, or exits when no profile turn is live. Sending
  text in a profile lens while that profile responds redirects the live turn with
  the typed correction.

## Selecting text

Terminal mouse tracking is always on so clicks reach Stage. Native terminal
drag selection is not available in this mode. App-level text selection and copy
are planned but not implemented.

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
set — `session_id`, `execution_generation`, `prompt_id`, `choice` — because
`request_id` is not a canonical key and the gateway refuses it. The generation is
coerced with `Number(...)`, so a numeric-string generation is accepted while a
missing or non-numeric one is refused. A successful answer removes the card from
the view immediately and shows a transient acknowledgement that clears after
about three seconds. The card is shown only in the lens of the member that owns
the approval; its command wraps inside the card, and its choices are clickable
while the card is open. The card's visible box is vertically centered in the
terminal: the transcript viewport above it gives up rows, and a spacer below it
keeps the composer and tab row at the bottom edge. On a terminal too short for
that split, the card falls back to the bottom-of-transcript placement. A green
`!` on a tab indicates a pending approval. Failed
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

## Status board

The status row shows the focused member: model, tool, activity and elapsed time from
the plugin driver, including the current tool and queued state. The status board
and active tab use a solid yellow orb while a member is busy; a queued profile
uses a green spinner and a connecting profile uses a blinking yellow orb. Awake tabs
use a grey filled orb and sleeping tabs use an empty `○`; streaming bubbles keep
their animated dots. The turn itself streams into its bubble as the
gateway emits frames — a dim reasoning line, the tool card, then the reply — and
the settled turn is read back with `session.resume`. The launch-skin icon is shown
only on the primary/default row; non-default rows start with the bare profile
name.

## Plugin-side layers

The plugin owns the room log, rounds, approvals and member activity. The layers
around it remain plugin-side:

- **Presence** — the default profile is awake; other members start asleep and wake
  on focus, mention, a member turn, or a due cron job. Awake tabs show a grey
  filled orb (`●`); a sleeping tab shows an empty `○` and dim grey text on a
  black tab row, so the labels stay legible on light terminal skins. A cron-woken
  member sleeps again after the hold window when idle.
- **Profile feed** — public Bot Chat speech, cron reports, and background-process /
  delegation notifications are read from each profile's `state.db`. Member room
  replies are excluded because the plugin room log already carries them.
- **Cron** — due jobs wake their profile; reports appear through the feed.
- **Capacity** — the status board probes each profile's configured endpoint for
  the `cap n/n serial` label.
- **Persistence** — the local transcript is restored on restart, filtered to the
  profiles in the current roster.

The status board does not currently show context usage, latency or token rate: the
driver exposes activity, not per-member session usage. Tool calls and diffs are
rendered from the streamed activity frames and the settled reply.

## Tool calls and diffs

A member turn opens its bubble on `message.start`. Reasoning (`reasoning.delta`)
renders as a dim `💭` line, tool activity (`tool.start` / `tool.complete`) as a `🔧`
card with its result, and the reply (`message.delta` / `message.complete`) completes
the same bubble. Every frame is bound by `admission_id`, so a reply to a queued
prompt is not shown in another turn. The settled turn is also read with
`session.resume`, which remains the authority for the final text and approvals.

See also: [Configuration](configuration.md), [Architecture](architecture.md).
