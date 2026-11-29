# Architecture

Hermes Stage is a terminal client over Hermes' local canonical gateway. It uses the
gateway's native hosted-room surface (`groups.*`): one durable room entity, one hidden
member session per profile, and one shared transcript.

## Main components

- **Gateway connection** — one authenticated WebSocket connection to the default
  profile's gateway. It is profile-bound, so it seats its own profile plus the
  profiles named in `hosted_rooms.profiles`.
- **Hosted room** — `groups.create` creates (or adopts) one stable room id. The room
  lives in the gateway's store (`hosted_rooms` / `hosted_room_events`). Relaunching
  Stage reuses the same room and member sessions.
- **Hidden member sessions** — a member's turns run on a hidden session titled
  `Group: <room>` with source `bot_room`; it never appears in the session picker.
- **Shared transcript** — Stage polls `groups.log` every 2 s and renders the room's
  `message.user` / `message.member` / `turn.*` / `room.activity` events.
- **Profile lenses** — tabs render a filtered view of the same room log.
- **Discussion policy** — the gateway enforces round/message budgets and schedules
  responders. Stage does not build per-member prompts or run its own round scheduler.
- **Status board** — fed by `groups.state`: member activity, tool progress, pending
  actions, and room counts.
- **Approvals** — rendered from `groups.state` pending actions and answered with
  `groups.approve`.
- **Stop / continue** — `/stop` uses `groups.stop`; `/continue` uses
  `groups.continue` for a bounded discussion.
- **Screen-budgeted dialogs** — approval and profile-picker rows are deducted from the
  transcript viewport. Approval text truncates with a marker; the picker scrolls.

## Event flow

Stage sends user text with `groups.send` and polls the room log after the last event
it rendered. A changed `authority_epoch` means the room state moved and the log is
read again. Approval requests and retry actions come from `groups.state`
`pending_actions`. Reads and writes surface failures as notices; Stage does not
silently retry a send. A room preparation failure is a gateway `member.unavailable`
event and renders as a machine notice, so an unanswerable send is visible instead
of looking like silence.

## Rendering model

Stage uses Ink with a fixed transcript viewport and incremental repainting. Profile
tabs are not separate sessions; they are lens views over the shared room state.
The status board shows the focused member's activity and model.

Bubbles are directional: the user's own bubbles and a bot bubble that addresses a
peer sit left; ordinary bot replies sit right; ambient machine notices render as a
full-width centred row with no frame or speaker label.

## Performance

- Completed bubbles are memoized; polling replaces status only, not the whole log.
- The transcript is windowed to the visible tail (viewport plus scroll offset,
  capped at eight screens).
- The animation tick runs on a 1 s interval; there is no per-token stream in hosted
  mode.
- The initial replay starts near the room's current `next_seq`, not at the beginning
  of history.

## Limitations

- The gateway does not stream token deltas to a hosted-room client. Replies appear
  when the member's `message.member` event lands; tool progress comes from
  `groups.state`.
- Member sessions are per-profile execution contexts by design. A single shared
  session across profiles is not supported.
- The room member roster must be seatable by the owning gateway. In a profile-bound
  connection that means `hosted_rooms.profiles` entries; a host-scoped connection
  (Desktop) seats served siblings without entries.
- Cron jobs, public profile speech, and background-process / delegation
  notifications are mirrored plugin-side from each profile's `state.db`; they do
  not live in the gateway log.
- The gateway does not expose per-member session usage through `groups.state`, so
  the status board shows context, latency and token rate as unavailable.
- The store's storage cap is 128 members; the Discussion policy no longer enforces
  the old 6-member ceiling.

See also: [Development](development.md), [Security and disclosures](security.md).
