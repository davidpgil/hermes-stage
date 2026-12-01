# Using Stage

Hermes Stage is one plugin-owned hosted room with multiple profiles. Profile tabs
are display lenses over the same transcript, not separate private chats.

## Room model

- `STAGE` shows the unfiltered room.
- Each profile tab filters the same room log to that profile's lens: user messages
  aimed at that profile, that profile's replies, and peer messages that cite it. A
  bare `STAGE` message stays in `STAGE` and is not duplicated into profile tabs.
- A bare message in `STAGE` triggers all members when nobody is mentioned.
- A bare message in a profile lens prefixes that member's `@handle`, so only that
  member is routed.
- A bot reply containing `@name` is public and can pull that member into the next
  discussion round.
- **Peer-send indicator** — when a member reply addresses another member, a profile
  lens shows a gray `<sender> → <recipient>` marker and keeps the reply body by
  default; `HERMES_STAGE_PEER_BODIES=0` hides the body. `STAGE` always keeps the body.
  A handle glued to punctuation (`@name:`, `@name.`) resolves normally.
- Member turns run through `session.create {profile}` / `prompt.submit {profile}`
  and are read with `session.resume {profile}`; the sessions are hidden from the
  session picker.
- Relaunching Stage restores the locally persisted transcript.

The plugin owns the round and message budget: three rounds and
`max(10, members × 3)` messages per discussion. The gateway's six-member roster cap
does not apply, and no sharding is used.

## Controls

- **Enter** sends a message.
- **Tab / Shift+Tab** cycles profile lenses.
- **Esc** returns to `STAGE`.
- **Shift+Arrow** changes the focused profile.
- **`@focus`** opens the profile picker.
- **PgUp / PgDn** and the mouse wheel scroll the transcript.
- **`/stop`** asks the gateway to stop the room's live work.
- **`/continue`** grants one more budget after a bounded discussion.

## Mentions and alignment

Mentions are highlighted as blue text tokens only: `@name`. There is no
`@all` or `@everyone` broadcast address; a bare message in `STAGE` is the only
“everyone” path.

Stage normalizes display-name mentions to profile handles before sending, so a tab
name such as `Scout · Navigator` can be addressed as `@Scout` and arrives at the room as
`@scout`.

Bot bubbles that initiate a peer exchange are left-aligned; ordinary bot replies are
right-aligned; peer markers stay left-aligned and render without an empty speaker
header. Ambient machine notices render as full-width centered rows with no speaker
label.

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
`request_id` is not a canonical key and the gateway refuses it. Failed and
cancelled turns surface as machine notices. Use `/stop` to interrupt the room's
active member sessions.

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
the plugin driver, including the current tool and queued state. The turn itself
streams into its bubble as the gateway emits frames — a dim reasoning line, the tool
card, then the reply — and the settled turn is read back with `session.resume`. The
launch-skin icon is shown only on the primary/default row; non-default rows start
with the bare profile name.

## Plugin-side layers

The plugin owns the room log, rounds, approvals and member activity. The layers
around it remain plugin-side:

- **Presence** — the default profile is awake; other members start asleep and wake
  on focus, mention, a member turn, or a due cron job. A cron-woken member sleeps
  again after the hold window when idle.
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
