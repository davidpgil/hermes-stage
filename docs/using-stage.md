# Using Stage

Hermes Stage is one shared hosted room with multiple profiles. Profile tabs are
display lenses over the same transcript, not separate private chats.

## Room model

- `STAGE` shows the unfiltered room.
- Each profile tab filters the same room log to that profile's lens.
- A bare message in `STAGE` triggers the gateway's round-0 responders (everyone when
  nobody is mentioned).
- A bare message in a profile lens prefixes that member's `@handle`, so only that
  member is routed.
- A bot reply containing `@name` is public and can pull that member into the next
  discussion round.
- Member turns are hidden `Group: <room>` sessions in each profile's own store; they
  are not visible in the session picker.
- Relaunching Stage reuses the same room and member sessions.

The gateway owns the round/message budget. `hosted_rooms.discussion.max_rounds` and
`max_messages` control it; configure them in the root home that holds the room store.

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

Mentions are highlighted as blue text tokens only: `@name`. `@all` / `@everyone` are
handled by the gateway's discussion policy.

Stage normalizes display-name mentions to profile handles before sending, so a tab
name such as `Scout · Navigator` can be addressed as `@Scout` and arrives at the room as
`@scout`.

Bot bubbles that address a peer are left-aligned; ordinary bot replies are
right-aligned. Ambient machine notices render as full-width centered rows with no
speaker label.

## Member sessions and context

Each member has one hidden per-room session (`Group: <room>`), so its context
survives across turns and Stage restarts. The gateway bounds each turn to the room
transcript since that member's last turn. Use `/continue` when the discussion hits
its reply/round budget.

## Approvals and recovery

Approvals come from `groups.state` pending actions and are answered with
`groups.approve`. Failed, cancelled, deferred and retryable turns surface as machine
notices. Use `/stop` to stop the room's live work; use `groups.retry` (surfaced by the
gateway) for a retryable attempt.

## Status board

The status row shows the focused member: model, tool, activity and elapsed time from
`groups.state`. It does not stream per-token output.

## Plugin-side layers

The gateway owns the room log, rounds and approvals. Several surfaces remain
plugin-side because the gateway contract does not carry them:

- **Presence** — the default profile is awake; other members start asleep and wake
  on focus, mention, a member turn, or a due cron job. A cron-woken member sleeps
  again after the hold window when idle.
- **Profile feed** — public Bot Chat speech, cron reports, and background-process /
  delegation notifications are read from each profile's `state.db`. Hosted
  `Group: <room>` replies are excluded because the room log already carries them.
- **Cron** — due jobs wake their profile; reports appear through the feed (and a
  gateway-delivered cron post is deduplicated against the feed copy).
- **Capacity** — the status board probes each profile's configured endpoint for
  the `cap n/n serial` label. The gateway still owns admission.
- **Persistence** — the local transcript is restored on restart, filtered to the
  profiles seated in the current room.

The status board does not currently show context usage, latency or token rate:
`groups.state` exposes member activity, not per-member session usage. Tool calls
and diffs still stream only as `message.member` and `member_activity` frames; there
are no token deltas.

## Tool calls and diffs

Member turns are rendered when their `message.member` event lands. Tool activity is
shown from `groups.state` member activity (`tool`, `progress_at`). Inline streamed tool
diffs are not delivered to a hosted-room client.

See also: [Configuration](configuration.md), [Architecture](architecture.md).
