# Changelog

All notable changes to Hermes Stage are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.23.7] - 2026-12-30

### Fixed

- Up and Down move the row inside the cron list, the delegated-card list, and
  the leaf history. Enter opens that row. Those keys no longer move the rail
  while the list is open.
- A profile with a past worker run keeps its worker row, so the reasoning
  panel can be opened after the run ends. The row opens the run that has
  visible reasoning, not a newer run whose only message is hidden.
- A finished leaf now keeps its child session, so the leaf panel can show
  that session's reasoning. The panel opens that leaf under the profile that
  owns the session.
- The leaf, delegated card, worker, and cron detail transcripts scroll by line
  with PgUp, PgDn, Shift+Up, Shift+Down, and the wheel. The wheel moves the
  open list or trace instead of the room. A real newline starts a new row.
  The scrollbar sits inside the panel border. The header shows the visible
  line range.
- A list under a profile marks every row with a pointer. The current row is
  gold on a dark band, so a leaf, a card, and a cron job read as clickable.
- Ctrl+C writes the terminal restore and clears the primary screen, then exits
  without the shell word Killed and without letting Ink paint the last frame.

## [1.23.6] - 2026-12-30

### Changed

- `/exit` is listed with `/quit`. Both leave Stage.
- The catalog pull request leads with Major Features and Improvements, then the changelog since the previous catalog pin. Rewrite `docs/catalog-highlights.md` for that span before running the helper.
- The cron rail row says `cron`. The panel header shows the job count.
- Clicking a cron row opens that job: name, schedule, state, next run, and prompt.
  Escape returns to the list.
- A manual job is `💪 manual` on the list. Its title and prompt are in the detail.

### Fixed

- Ctrl+C and Escape leave the alternate screen, turn mouse tracking off, show the
  cursor, and drop raw mode before the process exits.

## [1.23.5] - 2026-12-30

### Changed

- The rail button and the status row share one mark slot, and the slot is never
  blank. Highest first: a green `?` for an approval on any thread, a blue filled
  circle for a finished unread reply, a bee or leaf for swarm and delegation
  work, red braille while stopping, green braille while streaming, yellow braille
  while queued, grey braille while waiting, a red circle for a finished error, a
  blinking yellow circle while connecting, a hollow grey circle while asleep, and
  a filled grey circle while awake and idle.
- A bee or leaf owns the slot. The profile name carries the live turn color
  (green, yellow, red, or grey). The avatar block stays the profile color. The
  `?` and the blue circle replace the bee or leaf until they clear.
- A click does not replace a live work mark with the idle grey circle. Opening a
  thread keeps a queued, streaming, stopping, or waiting status.

### Fixed

- The blue unread circle appears only when a member turn settles, not while the
  reply is still arriving. A queued settle, a pass, a failure, and a cancel do
  not raise it. A new turn clears it so the live braille stays visible, and the
  circle returns when that turn settles.
- A review summary no longer raises the blue circle. A member row with no turn
  id does not raise it while that profile is still streaming, queued, stopping,
  or waiting.
- A feed assistant or cron reply is marked unread only after a later poll sees
  the same text. The cron job handoff does not raise the circle. A finished
  background job still marks on the first poll.

## [1.23.4] - 2026-12-30

### Fixed

- Notification orbs are visible again in the rail and the status board. The rail
  sorts unread threads to the top but its auto-scroll followed the active
  thread, so an unread block could sit outside the visible window; it now
  scrolls to the first unread block and resets manual scroll when the unread set
  changes. The status board now shows the unread orb for a sleeping or
  connecting profile instead of `○ asleep`, matching the rail. The automatic
  startup selection no longer clears the top thread's unread marker: `switchRoom`
  takes a `clearUnread` option and the startup selection passes `false`, because
  selecting a thread at launch is not a read.

## [1.23.3] - 2026-12-30

### Fixed

- A thread switch no longer seals an in-flight member turn as interrupted. The
  detached thread's client is parked and adopted when the thread is reopened, so
  the live turn keeps running, the pending `thinking…` bubble stays on screen,
  and the reply lands on the same turn. The detached log wins over the saved
  snapshot, which seals an open bubble only for a process that actually exited.
  Room members are indexed by `member_id` or `memberId`; a lookup that missed
  dropped the reply.

## [1.23.2] - 2026-12-30

### Fixed

- A profile feed notification is now stored in the thread that owns the profile
  (its group thread if grouped, else its solo thread), not in whatever thread is
  active. Previously a notification from a profile outside the active thread was
  appended to the active thread and then dropped by the seat filter on the next
  boot, leaving an unread rail marker with no message. The feed also marks the
  profile unread only when the bubble was actually stored. The routing helper is
  `feedThreadForProfile`.
- The architecture and usage docs now state the crew-sized feed roster and the
  thread-ownership rule for feed bubbles.

## [1.23.1] - 2026-12-29

### Fixed

- Unread notification markers are stored in a global
  `state/hermes-stage-unread.json` instead of each thread snapshot. A
  notification from a profile outside the active thread now marks that
  profile's rail button, survives a thread switch, and clears only when the
  profile's thread is opened.
- The profile feed polls every profile in a crew-sized roster instead of only
  the active thread's members, so cron and automation notifications from
  sleeping profiles reach the room.
- A persisted feed cursor more than 24 hours behind a profile's latest public
  row is reseeded to that row's tail instead of replaying the backlog into the
  transcript. The window is configurable with
  `HERMES_STAGE_FEED_BACKLOG_SECONDS`.
- The feed's synchronous fallback path applies the same cursor reseed, so a
  worker failure cannot replay stale history.

## [1.23.0] - 2026-12-29

### Added

- A cron row under each profile tab opens a read-only `CronPanel` listing the
  profile's scheduled jobs, their schedule, state, and next run. The panel
  scrolls with PgUp/PgDn and the mouse wheel.
- A delegated row under each profile tab opens a read-only `DelegatedListPanel`
  listing the profile's delegated cards. The list scrolls and selecting a card
  opens the existing per-card `DelegatedPanel`.
- A background thread poller keeps a detached thread's in-flight member turn
  alive while the user views another thread, projects its events into that
  thread's log, and persists the reply so it is present when the thread is
  reopened.

### Changed

- The rail renders one `↳ delegated · N` row and one `⏰ cron · N` row instead
  of one row per delegated card. Cursor keys and click rows follow the same
  single-row targets.
- The status board keeps a global status map, so the rail shows unread, ready,
  connecting, asleep, and queued states for inactive threads as well as the
  active one.
- The timeline stays visible in profile lenses when the terminal is wide
  enough, instead of being replaced by a blank column.
- Profile icons are no longer rendered anywhere. The rail uses the profile's
  colour block; bubble headers and the status board carry no profile icon.
- Emoji glyphs are no longer dimmed. The reasoning `💭` prefix, the copy icon,
  and the `⚙`/`⚡` tag glyphs render at full colour; only the surrounding text
  is dimmed.
- The copy icon is `❐` (U+2750), which the installed fonts cover, instead of
  `⧉` (U+29C9), which rendered as tofu.
- Member sessions expose the kanban toolset when the profile's CLI toolset
  includes `kanban`; the gateway reads that list from the profile config.
- `README.md` now lists the runtime, package, optional, and test-only
  dependencies. The pre-commit hook refuses a README without a `## Dependencies`
  section.

### Fixed

- Pressing Ctrl+C no longer leaves a stray `room…` line in the terminal after
  the alternate screen is restored.
- The rail's delegated and cron rows no longer use invisible per-card cursor
  keys that the rail never rendered.
- The six local test expectations that drifted with the new rail, status, and
  lens behavior are updated.

- The leaf history panel now fits the content viewport. Each leaf row is
  truncated to one line, so a long goal no longer grows the box past the
  bottom of the screen. The panel scrolls with PgUp/PgDn, the mouse wheel, and
  a clickable or draggable scrollbar.
- On a default launch, Stage selects the rail's top thread instead of the
  default profile's solo thread. Only the selected profile shows its sub rows;
  profiles below hide them.
- A solo profile lens now keeps the rail cursor on that profile's own thread
  button. The cursor key was built as a group member key, so the fallback landed
  on the top recency thread and two profiles looked selected at once.
- The rail's group member box no longer paints a gold border when the group
  header is selected. Only the active member row paints its own fill, so two
  profiles do not look selected at once.
- The `scripts/hermes-stage` launcher runs Python in isolated mode (`-I`), so a
  stray `PYTHONHOME` or `PYTHONPATH` in the caller's shell cannot break
  interpreter startup with `ModuleNotFoundError: No module named 'encodings'`.
  The launcher also drops `PYTHONPATH` from the child environment; it sets
  `HERMES_STAGE_PYTHONPATH` explicitly.
- The launcher resolves `node` from `HERMES_STAGE_NODE`, then `PATH`, then the
  Hermes tools directory, so a stale `~/.local/bin/node` symlink does not block
  startup.

## [1.22.7] - 2026-12-26

### Fixed

- Group merge no longer uses the join cursor to exclude the message that pulled
  the member in. The address filter already keeps the member-addressed
  conversation and its own replies, so the join-time filter is removed.

## [1.22.6] - 2026-12-26

### Fixed

- A quiet group no longer dissolves while a member turn is pending. The 30 s
  sweep retries after the turn settles, so the pending bubble is not merged as
  an interrupted empty reply.
- Group merge now copies only the conversation addressed to the leaving member
  and that member's own replies, not the entire group history. The join boundary
  includes the message that pulled the member in.
- Dialogue timestamps are normalized to seconds for deduplication, so rebuilt
  and authoritative entries do not duplicate the same reply.

## [1.22.5] - 2026-12-26

### Changed

- Group dissolve now merges the shared transcript and dialogue into each leaving
  member's solo thread. The member's cursor resets to zero so the next prompt
  includes the conversation it participated in; the prompt planner still applies
  the bounded 32K/8K caps. Bubbles and dialogue entries are deduplicated.
- Leaf history, worker, and delegated panels scroll with PgUp/PgDn and
  Shift+Up/Down. The panel header shows the visible range.
- The rail `leaves` row no longer shows a count. The count appears only in the
  leaf history panel title.

## [1.22.4] - 2026-12-26

### Changed

- Delegated rail rows now open a read-only delegated-card panel instead of
  switching straight to the child profile's thread. The panel shows the card id,
  title, status, parent, tenant, session id, and any worker messages. An archived
  card that never ran shows `session none (card archived before run)` instead of
  an empty click.
- The launcher defaults `NODE_ENV=production`, so `hermes-stage` alone runs the
  production React build. Set `NODE_ENV=development` explicitly to run the
  development build.

### Fixed

- An interrupted turn now renders `*[interrupted]* — send the message again`
  instead of an empty body. A cancelled turn row also suggests resending the
  message.

## [1.22.3] - 2026-12-26

### Fixed

- Title logotype: the block-letter rows are drawn inside one fixed-width column,
  so the two shorter middle rows no longer shift one column right. The bottom
  row's stray `──` is restored to the four spaces between the two `S` glyphs.
- Composer hint: the direct paint path truncates the hint to the composer width.
  A long last-response hint no longer wraps past the composer and leaves its tail
  in the lower left of the profile rail.
- Pending turns: a member bubble with no text yet shows a bright `thinking…` line
  with animated dots instead of a dim empty frame. An interrupted turn keeps the
  bubble and shows `*[interrupted]*` rather than an empty body.

### Changed

- Sleeping profile buttons use a brighter border and a muted label instead of a
  dim gray label, so an asleep profile remains readable without waking it.
- The rail delegation-history row is labelled `leaves·N` instead of
  `history · N`; it still opens the durable delegation ledger panel.

## [1.22.2] - 2026-12-25

### Changed

- Internal module extraction with no behavior change: session bookkeeping moved
  to `room-sessions.mjs`, hosted-room presence, feed/cron, and thread wiring
  moved to `use-room-presence.mjs`, `use-room-feed.mjs`, and
  `use-room-threads.mjs`, and Stage render helpers plus self-contained menus and
  panels moved to `stage-transcript.mjs`, `stage-menus.mjs`, and
  `stage-panels.mjs`.
- Event and input paths: gateway event projection moved to `room-events.mjs`,
  connection boot and reconnect to `room-boot.mjs`, approval cards to
  `room-approvals.mjs`, discussion queues to `room-queues.mjs`, and the
  keyboard handler to `stage-input.mjs`.
- Composer cursor: the draft cursor is a grapheme index across `composer.mjs`,
  `composer-host.mjs`, `commands.mjs`, and `stage-input.mjs`. Emoji and
  combining characters move, delete, and replace as one cell; paste-chip
  offsets are converted at the boundary.
- Cleanup: the extracted session and discussion stores take only the state they
  use; unused constructor options are removed.

## [1.22.1] - 2026-12-25

### Fixed

- Turn orchestration: the bounded discussion pause is reachable
  (`budgetFor(n) = max(2, floor(n / 2))`), resume stores the paused profile
  rather than an index, and `SpeakCap` is clamped by the probed capacity gates.
  `/new`, `/branch`, and `/resume` refuse while a turn is active; `/stop`
  cancels queued turns; reconnect marks every discussion cancelled.
- Gateway lifecycle: a stale socket close no longer knocks a healthy reconnect
  offline, group threads update activity on send and message events, the lock
  race is closed, and corrupt room state falls back to a `.bak` with a notice.
- Composer and input: the composer listener is a `Set`, slash completion passes
  the cursor, the leaf view handles `/stop` before steering, approval cards
  render in the STAGE view, and raw LF/CRLF chunks submit.
- Python and tool surface: `stage-fold` strips matching quotes, non-numeric
  `seq`/`round`/timestamps use `_safe_int`, string `members` is normalized,
  Python and JS room-id sanitizers match, a pinned missing Kanban DB blocks,
  and `resolve_standin_profile` runs only for relevant tools.
- Data and feed: the Kanban mirror uses an explicit `seeded` flag.
- P2 hardening: content-hashed height stamps, a finite-clip stream paint path,
  a timeline that resumes following activity, feed-state invalidation for leaf
  and worker reads, bounded cron and transcript memory, a `0600` prompt ledger,
  a bounded thread cache, collision-free thread ids, `/queue add` as a prompt,
  escaped and latest-match room reply recovery, bounded delegation reads,
  in-place final text, surfaced registry errors, cleared `boundedRef`, flushed
  pending saves, idle session detach, boot retry, forward `read_room` and
  `search_room` cursors, the `stage` board default, archived-room refusal,
  loopback-only capacity keys, broker child reaping, a tighter live-tree match,
  all command fields rewritten, and a guarded `stage_comment`.
- P3 hardening: config values are recomputed by `reloadConfig()`, the event,
  prompt, and dialogue logs use ring buffers, board and profile-state reads run
  in `feed-worker.mjs`, pure rail helpers live in `rail-cursors.mjs`, dead
  exports and duplicate helpers are removed, and `npm run lint` gates JS and
  Python syntax.

## [1.22.0] - 2026-12-25

### Added

- Delegated leaf steering. The leaf panel now carries a composer that sends a
  deterministic `Steer leaf <delegation_id>/<subagent_id>: <text>` message to
  the parent profile's Stage session. The parent model must call
  `delegate_task(action='steer')`; Stage cannot call that tool, so the request
  is indirect and not guaranteed.
- Completed leaf history. `readDelegationHistory` reads the durable
  `async_delegations` and `resumable_subagents` ledger, and a `history · N`
  sub-row opens a clickable `LeafHistoryPanel` of recent leaves.
- Swarm worker reasoning. `readWorkerExecutions` and `readWorkerMessages` read
  the assignee profile's `worker_executions` and worker session messages, and a
  `worker · <kind>` sub-row opens a read-only `WorkerPanel`. The sub-row appears
  only for a bee-marked profile.
- Delegated profile sub-rows. `readDelegatedProfiles` maps the board's
  `task_links` parent assignee to child cards, and a `↳ <child>` sub-row opens
  the child profile's thread.
- Live room switching. `/stage rooms` lists the registry rooms and
  `/stage rooms <id>` switches the active room.
- Nested leaf sub-rows. A leaf whose `parent_session_id` matches another leaf's
  session is indented under that leaf. Nested leaves are rare because
  `delegation.max_spawn_depth` defaults to 1.
- Board comment steering. `/board comment <task_id> <text>` asks the
  coordinator profile to call the new `stage_comment` plugin-host tool, which
  dispatches `kanban_comment`. The plugin still never writes the board itself.

### Changed

- The board panel now lists the room's open cards and the comment hint instead
  of only the first card.

## [1.21.25] - 2026-12-24

### Added

- Delegated leaves are visible under the delegating profile. A profile with live
  `delegate_task` children carries the leaf glyph and a one-row leaf sub-row for
  each child. Clicking a leaf opens a read-only reasoning panel sourced from the
  parent profile's `state.db` subagent session. The leaf is a session, not a
  profile, and it is not a prompt target.

### Changed

- The board's `delegate` mark is removed. A delegated Kanban card is a delegated
  profile, not a delegation leaf, and it no longer gets a special icon.

## [1.21.24] - 2026-12-24

### Changed

- Swarm members render as solo rail buttons with the bee glyph. The `swarm · N`
  group header and joined member box are removed, so a swarm no longer looks
  like a booth. The bee mark still comes from `readWorkerMarks`.

## [1.21.23] - 2026-12-24

### Fixed

- The right rail no longer shifts on a dialogue bubble's header row. A wide
  profile icon in the bubble header rendered one cell wider than the layout
  expected and pushed the timeline and scrollbar right. Member bubbles no longer
  carry the launch-skin icon, and the transcript viewport clips horizontal
  overflow so content cannot push the right rail.

## [1.21.22] - 2026-12-24

### Fixed

- Opening a profile lens no longer resorts the rail. The rail order is driven by
  a notification rank that is written when a notification lands and is not
  cleared when the badge clears, so a click keeps the profile in place while a
  new notification still stacks to the top. The rank is seeded from persisted
  unread counts at launch.

## [1.21.21] - 2026-12-24

### Fixed

- Rail notifications from inactive threads float to the top in received order.
  The rail reads each thread's persisted unread counts and notification times
  instead of only the active room's state, so opening a thread no longer
  promotes its unread marker to the top. Opening a thread clears its unread
  marker. A solo profile button opens that profile's lens, so clicking it
  clears the unread marker.
- Markdown curation is a release gate: `scripts/check-markdown-curation.sh`
  checks staged `*.md` files for size budgets and giant single-line dumps, and
  the private design document has its own budget in the private goal-sync helper.
- A member reply that finishes after Stage closes is recovered from the hidden
  `Group: <room> · <launch>` session into the room state on relaunch. The
  interrupted empty bubble is filled with the final assistant message and the
  reply enters the restored dialogue.

## [1.21.20] - 2026-12-23

### Fixed

- Board-event thread appends coalesce into one file write instead of rewriting
  the thread on every event.
- Capacity helper `/v1` stripping matches the Node helper.
- `npm test` also runs the Python checks. Proposed rooms of kind `group` or
  id `solo-*` stay refused.
- Development layout lists the plugin host, dispatch guard, and bundled
  protocol skill.

## [1.21.19] - 2026-12-23

### Fixed

- Feed: grapheme paste budget, empty-tenant swarm buckets, object payload
  summaries, board-cursor reset after DB recreate, cron-wake set prune,
  array feed cursors, invalid hex skin colours, colliding swarm/room ids,
  and a member appearing in both a group and a swarm.
- Room core: queued turns clear on `message.start`, shared `task_id`, wake
  refund on failed submit, timeout interrupt fetches generation.
- Composer: typing inside a chip maps into the body, paste labels keep `..`
  in the preview, slash skills rank by usage, catalog errors show, unique
  completion keys, `/NEW` is stock, history/config clip by grapheme.
- Pass bubbles keep a stable memo identity. Stream paint no longer replaces
  the settled transcript array on the animation tick.
- Hooks fail when GOAL sync is not executable, name a missing version token,
  and apply the `@handle` gate to commit messages, pre-push, and PR text.
  Pre-push skips image binaries. `reset-stage-room.sh` clears live thread
  files. Catalog helper accepts a SHA as `$1`.

## [1.21.18] - 2026-12-23

### Fixed

- `/new` detaches the old gateway subscription instead of calling a missing
  `session.close`. `/new <title>` is honoured. `/resume` and `/branch` detach
  too.
- Down on a draft no longer recalls history. A failed submit restores a folded
  paste chip. `/stop` with no live turn clears the composer.
- Helper paths use `fileURLToPath`. A send on a closing socket cannot crash
  Stage. Bare `timeout` text is not retried.
- Room tools clamp a non-numeric limit. Proposed rooms cannot use `solo-` ids
  or kind `group`. Board-count failures fail closed.
- Group registry reads `HERMES_STAGE_GROUP_CAP` and ignores a string `members`
  value. Broker and grant reads cap the request line.
- `fitTail` with a one-line budget stays one line. Connecting status uses a
  fixed-width glyph. Whitespace-only tool summaries are not budgeted as a row.

### Changed

- Docs: Kanban heartbeat routing, session-create timeout, stock command list,
  per-thread state files, and the development layout.

## [1.21.17] - 2026-12-23

### Fixed

- A feed worker that exits without an error event no longer hangs the poll
  chain. Stream paint wraps at the bubble content width. Group rail clicks
  follow member order, not the previous row occupant.

## [1.21.16] - 2026-12-23

### Fixed

- The one-process lock uses an exclusive create, so two launches cannot both
  win.
- `HERMES_STAGE_RECONNECT_MAX=0` disables reconnect.
- A refused turn refunds its token reservation. Cancelled turns free a SpeakCap
  slot without halving the cap.
- Alias cycles stop after five hops. Skill and send slash turns drop their
  synthetic discussion when they finish.
- Receipt fallback maps failed and interrupted outcomes instead of treating
  them as complete. `/continue` reuses the outbound discussion queue.
- A thrown discussion is removed from the room maps.
- The summary fold includes round 0 and user messages (seq cursor).
- `/bg` and `/btw` keep a pasted body. Ctrl+U at cursor 0 is a no-op. Path
  completion opens on a path-like token. `/history` caps its output. Menu Back
  and `@mention` no longer wipe the draft.
- Kanban CLI guards match positional assign, quoted values, abbreviated flags,
  and `kanban --board <slug> swarm`. Live-tree writes include relative paths
  and `execute_code`.
- Python room tools use the same room-id sanitization as the Node host. The
  fold command only reads fold-request files in `state/`.
- The ticket broker reads child lines from a raw buffer and waits up to 90s
  for a cold hello.

## [1.21.15] - 2026-12-23

### Changed

- The README is how to launch Stage and a flowchart of how it works. Install,
  keymaps, and limitations live in `docs/`. The pre-commit hook requires
  `How to use`, `How it works`, and a mermaid fence.

## [1.21.14] - 2026-12-22

### Fixed

- A second Stage process now exits instead of opening another gateway socket.
- Kanban mirror and worker-mark polls run every 15s, not 3s.
- The plugin hook refuses `hermes kanban swarm --verifier`, a dispatched
  synthesizer, a second running or ready card on the same assignee, and live
  plugin writes or git commits while named workers are running.
- Socket abort now uses a valid close code so Node's WebSocket actually drops.
  `/quit` and process exit abort the socket too.
- Stage no longer advertises unanswered server-to-client requests.
- A failed first gateway attach retries instead of staying offline.
- Named-profile plugin hosts resolve the shared board from the install root,
  so the dispatch guards run there too.
- Default-room persist and board reads use the resolved thread id, not `stage`.
- `/history` reads `text`. `/model` and `/branch` use `session.mutate`.
  `/rollback diff` calls `rollback.diff`.
- Composer menus follow the cursor token and replace the whole token.
  Word kill on a paste chip removes the chip.
- Reconnect cancels orphaned turns, resets SpeakCap, and seals streaming bubbles.
- Timeline clicks map to the visible window. Approval row budget uses Ink wrap.
- Worker bees only for running/ready swarm or delegate cards, not todo.
- Long STAGE prompts no longer trip the swarm-offer notice.
- Scrollbar pads unused rows. Swarm headers no longer clip with a stray ellipsis.

## [1.21.13] - 2026-12-22

### Fixed

- The dispatched-worker bee is steady. It no longer blinks on the animation tick.

## [1.21.12] - 2026-12-22

### Fixed

- Opening a worker thread no longer jumps that button to the top of the rail.
  Machine and board rows do not count as speech recency.
- Named workers who share an open board tenant render as a `swarm · N` block.
  Clicking a member still opens that member's own thread.
  Corrected in 1.21.24: swarm members render as solo buttons with the bee glyph,
  not a group block.

## [1.21.11] - 2026-12-22

### Fixed

- Heartbeat board events no longer land in the transcript. A dispatched worker
  flashes a bee on the rail while its card is running.
  Corrected in 1.21.13: the bee is steady.

## [1.21.10] - 2026-12-22

### Fixed

- Opening a worker thread hydrates that assignee's board history. STAGE on
  that thread keeps heartbeat rows; the coordinator STAGE view still hides
  them. An empty save no longer overwrites a thread that already has bubbles.
  Corrected in 1.21.11: heartbeats stay off the transcript.

## [1.21.9] - 2026-12-22

### Fixed

- Clicking a profile button opens that profile's thread, so a dispatched
  worker's feed is visible there. The previous thread is saved on the switch,
  including an in-flight turn.

## [1.21.8] - 2026-12-22

### Fixed

- A dispatched worker's board events land in that profile's own thread as well
  as the current room. STAGE hides heartbeat rows so the coordinator transcript
  is not a pulse log. A thread switch now persists an in-flight turn instead of
  leaving only later machine rows.

## [1.21.7] - 2026-12-22

### Fixed

- Clicking a seated profile on the rail stays in the current thread and opens
  that profile's lens, so the coordinator transcript does not go blank.
  Corrected in 1.21.9: that click now opens the profile thread; the blank
  transcript was a skipped mid-stream save.
- Dispatched Kanban workers show a bee on the rail, stay awake, and their board
  events appear as kanban machine rows in the room.

## [1.21.6] - 2026-12-22

### Fixed

- Closing Stage (SIGHUP, SIGTERM, `/quit`, or a dead terminal) now aborts the
  gateway socket immediately, and inbound frames are deferred off the WebSocket
  read callback so a busy room cannot stall the gateway write path.

## [1.21.5] - 2026-12-22

### Added

- `/cron` lists the focused profile's jobs through `cron.manage` (read-only).
- A failed member submit can be retried: click the warning row, or type `/retry`
  while that profile is focused. This re-submits the failed Stage payload; it
  does not rewind the last agent turn.

## [1.21.4] - 2026-12-22

### Added

- Composer `@` completions now use the gateway `complete.path` listing, so
  `@file:` and `@folder:` keep offering paths after the colon, `@session:`
  lists stored sessions, and mid-line `@` tokens still open the menu. Path-like
  words (`./`, `~/`) complete the same way.

## [1.21.3] - 2026-12-22

### Added

- Stock composer commands the gateway refuses as `slash.exec` now run in Stage:
  `/new`, `/history`, `/save`, `/retry`, `/undo`, `/steer`, `/compress`,
  `/model`, `/config`, `/rollback`, `/agents`, `/bg`, `/btw`, `/branch`,
  `/timestamps`, `/reload`, and `/resume`. They appear in the `/` menu.

## [1.21.2] - 2026-12-22

### Fixed

- Typing `/` in STAGE loads the focused profile's stock command catalog
  instead of only Stage-local rows. A lens still uses that member's catalog.
- Skill and dispatchable built-in commands fall back to `command.dispatch`
  when `slash.exec` refuses them.

## [1.21.1] - 2026-12-22

### Fixed

- Typing `/` in STAGE lists local commands (`/queue`, `/stage swarm`, …) instead
  of asking to switch to a profile tab. Profile catalogs still load in a lens.

## [1.21.0] - 2026-12-22

### Added

- `/stage swarm` and a post-send offer when the message looks like multi-step
  work. Named workers go on the board; the coordinator synthesizes in Stage.
- Rail and activity marks: bee for a swarm worker, clipboard for a delegated
  child card. Live Kanban running/ready assignees poll every 3s.

## [1.20.6] - 2026-12-22

### Changed

- Unpinned stand-in selection is least-loaded: the named profile with the
  fewest running+ready Kanban cards. `HERMES_STAGE_WORKER_STANDIN` still pins.

## [1.20.5] - 2026-12-22

### Changed

- When a tool would assign dispatched Kanban work to `default`, the
  `pre_tool_call` hook rewrites the assignee to `HERMES_STAGE_WORKER_STANDIN`
  (or the first named profile on disk) instead of blocking.

## [1.20.4] - 2026-12-22

### Added

- `pre_tool_call` hook refuses `kanban_create` (and CLI `hermes kanban`
  `--assignee`/`--verifier`/`--synthesizer`/`--worker`) when the assignee is
  `default`, so a dispatched owner worker cannot be created from a Stage-loaded
  session.

## [1.20.3] - 2026-12-22

### Changed

- Coordinator is the synthesizer in the Stage session. Dispatched workers stay
  named profiles. Do not spawn `default` as a Kanban worker.

## [1.20.2] - 2026-12-22

### Changed

- Coordinator prompt and `stage-protocol` skill: assign dispatched Kanban
  workers to named profiles only, never `default`. The gateway owner refuses
  nested execution.

## [1.20.1] - 2026-12-22

### Fixed

- Member prompt headers list at most `MAX_ROOM_MEMBERS` handles, even if the
  caller passed the full install roster. Synthetic 8 / 32 / 256 install sizes
  share one header size (82 tokens in the prompt-size bench).

### Notes

- Runtime-scaling bench (fake gateway): 256-member burst, 256 addressed, boot
  spawns 1, peak concurrent turns 4, 256 submits, 0 deferred, 348 ms. Idle
  eviction of 64 sessions recreates 1 session on the next turn and keeps the
  cursor.

## [1.20.0] - 2026-12-22

### Changed

- Group threads cap at 4 members (Phantasy Star party size; context quality).
  `HERMES_STAGE_GROUP_CAP` is clamped 2 to 4.

### Added

- Adaptive speaking cap: a room starts with 4 concurrent member turns, adds a
  slot after a clean settle, and halves after a fail. Extra responders wait for
  the next batch.
- User sends queue: a new message waits until the previous discussion settles,
  then drains. A gateway reconnect keeps the queue and starts it again.

### Fixed

- Transient `prompt.submit`, `session.create`, and `session.resume` failures
  retry with the same delivery id so a timeout does not drop the turn or
  double-fire it.

## [1.19.1] - 2026-12-22

### Fixed

- The title screen centres the galaxy, logotype, HOW TO USE box, and
  `PRESS SPACE TO BEGIN` in the full terminal width instead of left-stacking
  them.

## [1.19.0] - 2026-12-21

### Added

- Rail ordering by recency: the thread with the most recent ping or
  notification (unread first, then last speech) sorts to the top, and inside a
  group thread the member with the most recent ping sorts to the top of the
  group.
- Grouped member buttons render joined in one box under a one-row `group · N`
  header; solo profile buttons stay vertically adjacent.

### Fixed

- A thread switch reuses the open gateway connection and only rebuilds the room
  driver, so switching profiles no longer mints a new ticket or waits on the
  gateway ticket broker.
- The composer re-measures its box on every render, so a wrapped draft paints
  at the composer's new top row instead of one row too low (the duplicated
  line).

## [1.18.1] - 2026-12-21

### Changed

- Removed the legacy default room state file and the dead launch-roster branch;
  the launch thread is `solo-default` with its own state file. The room tools
  (`read_room`, `search_room`, `room_state`) read the caller's thread state
  file: the active group thread that holds the profile, else its own
  `solo-<profile>` thread.

## [1.18.0] - 2026-12-21

### Added

- Dynamic threads and groups: every profile is its own thread (`solo-<profile>`);
  a mention edge (a user message naming a profile outside the thread, or a
  member reply citing a peer) pulls profiles into the owner's thread as a group
  of up to 8 that shares one transcript. The thread id stays the owner's solo
  id, so the shared transcript and the board tenant do not change.
- The group registry reuses the plugin store (`rooms` kind `group`, status
  `active`/`archived`, `updated_at`); the Node driver writes it through the
  `stage/group-registry.py` helper (the `HERMES_STAGE_PY` pattern). A quiet
  group (`HERMES_STAGE_GROUP_QUIET_MS`, default 10 min) archives and its members
  return to their own threads.
- The rail lists profile threads; a group thread renders a `group · N` header
  followed by its member buttons. The STAGE room tab is gone.
- `hermes-stage --activity` (`HERMES_STAGE_ACTIVITY=1`) shows the all-profile
  activity panel: one row per profile with status, current tool, and group.
- `PluginRoom.addMember` / `removeMember` for dynamic membership; a joining
  member starts at the current sequence.

## [1.17.1] - 2026-12-21

### Fixed

- The boot path threw `ReferenceError: DEFAULT_ROOM_ID is not defined` after
  `profiles.list` (the multi-room commit dropped the import while keeping the
  use), so the title screen stayed on `CONNECTING…`. The import is restored and
  a static check asserts every room-registry name used in `hosted-room.mjs` is
  imported.

## [1.17.0] - 2026-12-21

### Added

- Packaging and parity: `plugin.yaml` declares `python_dependencies: []` and
  `capabilities: []` (no privileged surface is used), and `board_state` is in
  `provides_tools`.
- Launcher flag `hermes-stage --board` (`HERMES_STAGE_BOARD=1`) shows the
  room-tagged board panel (read-only counts plus the first open card).
- Stage-local commands `/stage rooms` (registry rooms with member counts) and
  `/stage compact` (fold the room state head now).
- README documents the room/swarm model, the per-turn budgets, the substrate
  table, and the two failure modes (a member that never reads the room, a room
  that grows without summaries).

## [1.16.0] - 2026-12-21

### Added

- Swarm orchestration: the bundled `stage-protocol` skill (loaded as
  `hermes-stage:stage-protocol`) carries the room protocol, the coordinator card
  brief (Goal, Context, Constraints, Definition of done, Artifact paths), the
  worker summary rule, and `[SILENT]` / `NO_REPLY`.
- The `board_state` tool (toolset `hermes-stage`) reads the room-tagged Kanban
  cards read-only (`tenant = room id`), bounded to 50 cards, with counts by
  status, parents, and the last comment.
- Room tag contract: a room-tagged card carries `tenant = <room id>`; the room
  mirror filters `task_events` to the same tenant, so a non-room card never
  appears in the room.
- The coordinator profile's static prompt header names the room and the tenant
  and points at `board_state`; the reply instruction adds the `[SILENT]` rule.
- `isPass` treats `NO_REPLY` and `[NO_REPLY]` as a silent turn.

## [1.15.0] - 2026-12-21

### Added

- Runtime scaling: idle member sessions are evicted past
  `HERMES_STAGE_SESSION_IDLE_MS` and the least-recently used idle sessions are
  dropped over `HERMES_STAGE_SESSION_CAP`; a session with an active turn or a
  pending approval is never evicted. The room cursor and summary head survive
  eviction, so the next turn re-creates the session and still receives the
  dialogue since the cursor.
- A per-profile wake rate limit (`HERMES_STAGE_WAKE_RATE_MAX` wakes per
  `HERMES_STAGE_WAKE_RATE_WINDOW_MS`) and a rolling hourly token budget per room
  (`HERMES_STAGE_ROOM_TOKENS_PER_HOUR`). A turn over either limit is deferred
  with `turn.deferred` (`wake_rate_limited` or `token_budget`) before the
  pending bubble, and the cursor does not advance. Tokens are reserved at
  admission so a concurrent batch cannot overshoot the budget; a refused submit
  refunds them.

## [1.14.0] - 2026-12-21

### Added

- Multi-room rail: when the room registry holds more than one room, the rail
  lists every room top to bottom, each room tab followed by its member buttons.
  The active room's tab is the primary fill; an inactive room's tab is the muted
  fill and its members render asleep. Clicking a room tab switches rooms;
  clicking a member button switches to that room and opens that member's lens.
  Arrow keys move the rail cursor across rooms and members; Enter activates it.
- Per-room state: the default room keeps `state/hermes-stage-room.json`; any
  other room uses `state/hermes-stage-room-<id>.json`. The prompt ledger and
  fold request follow the same per-room naming, and the room driver is rebuilt
  for the new room's membership and state on switch.

## [1.13.0] - 2026-12-21

### Added

- A room registry in `plugin_db("hermes-stage")` (`rooms` and `room_members`
  tables): a room is a small fixed-membership team with a kind (`coordinator`
  5 to 8, `work` 2 to 6, `bulletin` announce-only), a coordinator profile
  (default `default`), and an optional board slug. The Node room driver reads
  the store read-only (`stage/room-registry.mjs`); tombstones never enter a room.
- The `stage_rooms` tool (toolset `hermes-stage`) lists rooms and proposes one;
  membership stays explicit.
- `HERMES_STAGE_ROOM` selects the room id this launch serves; when the registry
  has that room, its explicit membership wins over the launch roster.

## [1.12.0] - 2026-12-21

### Changed

- The `STAGE` room tab is now a true tab: a solid primary-color fill with black
  text that starts at the screen's left edge and ends where the old room button
  ended. It has no rounded border and no avatar block; the profile buttons keep
  their framed boxes.

## [1.11.0] - 2026-12-21

### Added

- A room membership cap (`HERMES_STAGE_MAX_MEMBERS`, default 8, clamped 2 to 8):
  the default profile first, then the rest in rank or name order. The header
  lists only the room's members' handles, so the header token count stays
  constant as the install roster grows.
- The `list_members` tool (toolset `hermes-stage`) lists the install roster on
  demand, paged by `query` and `limit`, with tombstones excluded.

## [1.10.0] - 2026-12-21

### Added

- A summary chain (`stage/summary-chain.mjs`) folds the room dialogue into a
  round-keyed, appendable state head (decisions, owners, open questions, file
  paths, unresolved failures), capped at about 2,000 tokens (8,000 characters).
  A fold runs at a round boundary when K rounds (4) passed since the last fold
  or M entries (12) accumulated.
- The Python plugin host registers the `stage-fold` command
  (`ctx.register_command`), which calls `ctx.llm.complete_structured` with a
  JSON schema. The Node room driver triggers it through `slash.exec` and stores
  the folded head; the head rides in the member prompt as the summary part.
- The addressed-delta flag now defaults to on (narrowed delivery) now that the
  summary head exists; `HERMES_STAGE_ADDRESS_FILTER=0` keeps the bounded peer
  delta.

## [1.9.0] - 2026-12-21

### Added

- A read-only Kanban board mirror (`stage/kanban-mirror.mjs`) polls
  `task_events` on the shared board DB and emits one dim machine row per new
  event, attributed to the task's assignee. The cursor seeds at the latest event
  id, so a restart does not replay board history. The plugin never writes the
  board.
- The Python plugin host registers `read_room`, `search_room`, and `room_state`
  (toolset `hermes-stage`). They read the persisted room state under the active
  profile home; results are bounded and carry an explicit truncation marker.
- `docs/native-surfaces.md` records the shipped Kanban access path and the
  Stage protocol tools.

## [1.8.0] - 2026-12-21

### Added

- Address-filtered member delivery behind `HERMES_STAGE_ADDRESS_FILTER=1`: a
  member receives only the entries addressed to it (a direct `@mention`, or a
  peer reply that cites its handle), with sender attribution such as
  `Message from @coder (round 7, triggered by @you): ...`. The catchup window
  ends at the last addressed entry, so the cursor advances only through
  delivered entries.
- The addressed prompt caps the delta at about 2,000 tokens (8,000 characters)
  plus the static header, and emits a mechanical note for rounds that carried
  messages but none addressed to the member.
- Handle resolution tries the canonical profile name first, then the friendly
  display name; a collision returns the roster instead of guessing, and
  tombstone profiles never resolve.

### Changed

- `prompt.submit` reuses a deterministic delivery id (`profile`, discussion,
  round, last delivered entry) as its `submission_id`, so the gateway's
  idempotency key dedupes a retry instead of re-injecting or double-advancing.
- Dialogue entries persist `addresses`, `round`, and `trigger`; entries written
  before this release carry no `addresses` field and stay addressed to everyone.

## [1.7.0] - 2026-12-20

### Added

- A per-turn prompt-size ledger in the Node room driver records the injected
  prompt breakdown (static header, folded summary head, volatile delta), the
  delivered and skipped event counts, and the round fan-out. Token counts are
  estimates at four characters per token; exact character counts ride alongside.
- `hermes-stage --prompt-size` (or `HERMES_STAGE_PROMPT_SIZE=1`) shows a
  separate prompt-size debug row beside the data row and appends each entry to
  `hermes-stage-prompt-ledger.jsonl` next to the room state file.
- `docs/native-surfaces.md` records which Hermes surfaces the plugin can call
  from Node versus Python, with the process map and the Kanban access path.

### Changed

- `planMemberPrompt` returns a `parts` breakdown alongside the prompt text; the
  assembled prompt text is unchanged.

## [1.6.4] - 2026-12-19

### Fixed

- A member's pending bubble, with the animated dots indicator, appears as soon
  as a user message routes to that member. The turn start is emitted before
  session creation or resume; failed or cancelled turns remove the pending
  placeholder.

## [1.6.3] - 2026-12-19

### Fixed

- Responders named in the same user message start their turns together instead
  of waiting for the earlier responder's turn to finish. A slow cold session or
  long turn on one profile no longer blocks the other mentioned profiles; turns
  within one profile remain serialized.

## [1.6.2] - 2026-12-19

### Fixed

- A user message that mentions one or more profiles anywhere in the message
  routes only to those profiles and ignores the last speaker. Mention resolution
  scans every resolved `@handle`, not just the first token. Member replies still
  cite peers only with a leading `@handle`.

## [1.6.1] - 2026-12-19

### Fixed

- The first user bubble in an empty room no longer appears in every profile
  lens. A first bare `STAGE` message routes only to the default profile; a first
  message addressed with a leading `@handle` appears only in that profile's lens
  and `STAGE`, like every later addressed message.

## [1.6.0] - 2026-12-19

### Added

- The transcript scrollbar track is segmented by the dominant profile avatar
  color in each region, and the thumb is a thicker white block. Clicking a
  colored segment jumps to that profile's latest bubble. No avatar color is
  white, so the thumb stays distinct from the rail segments.
- F5 and Ctrl+R force a one-off full repaint of the Ink frame.

### Changed

- Mention routing uses the first token as the addressee. A leading `@handle`
  routes to that member; a buried `@handle` later in the message reaches nobody.
  A member reply must start with a peer's `@handle` to pull that peer into the
  next round.
- Native wheel acceleration uses a 120 ms frequency window with a higher step
  and cap, so sustained scrolling ramps faster.

### Fixed

- Empty scroll-hint, notice, queued-image, approval-spacer, and short-transcript
  rows are filled with non-breaking spaces so Ink's incremental renderer
  overwrites stale cells above the composer and above the scroll hint.

## [1.5.3] - 2026-12-19

### Changed

- The title screen paints immediately while the gateway connects. Space
  during CONNECTING… enters the room as soon as it is online.
- The title galaxy uses the six theme colors, not a unique hex per
  character, so Ink does not lay out two thousand nodes on boot.
- The connecting spinner no longer redraws the galaxy.
- Boot only prewarms the default profile session. Other members open on
  their first addressed turn, so a cold `session.create` is not queued
  behind the rest of the roster.
- `session.create` waits up to 180s (was 60s). A sleeping profile's first
  turn was failing with `session_create_failed` while the gateway was
  still opening the session.

## [1.5.2] - 2026-12-19

### Changed

- Boot no longer waits for every profile's `config.get` before the title
  screen. Presentation settings load in the background after the room is
  online. Defaults (stamps on, reasoning shown) apply until those replies
  land.

## [1.5.1] - 2026-12-19

### Fixed

- A member reply that mentions a peer no longer hides its body in the sender's
  profile lens. The old thought summary (`💭 messaged <peers>`) made answers to
  the user vanish from that lens. The lens now keeps the full reply. Mentions
  still pull the named peer into the next round. Bot-to-bot DMs stay a feed
  rewrite.
- Unread profile tabs float to the top of the rail in the order those
  notifications arrived (newest first). After that, last-speech order is
  unchanged. The frozen room roster is not reordered.
- Typing `/` paints the Stage slash rows immediately. The gateway catalog is
  cached and served stale-while-revalidate, so the menu no longer sits on
  `loading commands…` until `commands.catalog` returns.
- A `[SILENT]` or pass reply renders a dim stand-by line (the profile's
  `pass_ack` flavor, or a short `used <tools>` line) instead of the marker.
- Bubble timestamps show on profile replies as well as user messages unless a
  profile sets `display.timestamps: false`.
- The transcript scrollbar is three columns wide, and the copy icon uses a
  four-column padded hit box.

## [1.5.0] - 2026-12-19

### Added

- Unread counts are persisted with the room state and restored on relaunch, so
  a profile's unread marker stays on the rail until that profile's lens is
  opened. The counts ride the same snapshot as the bubbles they refer to, so a
  restart restores both together.

## [1.4.0] - 2026-12-18

### Added

- Per-profile presentation settings are read from the gateway's `config.get`
  RPC and the `gateway.ready` skin payload. Each profile's own skin
  `bubble_border` drives its rail avatar and bubble edge (the deterministic
  palette remains the fallback), `display.show_reasoning` decides whether its
  sessions enable reasoning, and `display.timestamps` decides whether its
  bubbles show a stamp (stock default off). A live `skin.changed` frame
  recolours that profile without rebuilding the room.
- `HERMES_STAGE_SHOW_REASONING=0` (also `off`, `false`, or `no`) remains a
  global override that hides reasoning for every profile.
- Client-run `/paste` and `/image <path>` in the profile-lens command menu.
  `/paste` queues the host clipboard image through the gateway's
  `clipboard.paste` RPC; `/image <path>` queues a local file through
  `image.attach`. The gateway attaches the queued image to that profile's next
  turn. A badge above the composer shows the queued image until it is sent.
  Both rows appear in the slash menu even though the gateway's `slash.exec`
  refuses CLI-only commands.
- Client-run `/copy [N]` copies the focused profile's most recent reply (or the
  Nth most recent) to the clipboard through the existing clipboard path. It
  appears in the same client-run menu row class.

### Changed

- Profile loading is bounded and cached. Session prewarm starts the default and
  focused profiles first with at most two creates in flight; focusing a profile
  warms its session and slash catalog in the background. `commands.catalog` is
  cached per profile for 60 seconds and invalidated by `skills.changed`.
  Capacity probes run through a bounded pool and are cached for 30 seconds.
  The focused profile's catalog is preloaded after boot so opening the command
  menu is instant.

### Fixed

- The capacity helper strips an unquoted inline YAML comment from a profile's
  `model.base_url` and `model.default`, so a profile whose endpoint carries a
  trailing comment is probed instead of falling back to one slot.
- A streaming bubble's in-place paint now follows the transcript viewport's
  content offset and stays inside the viewport clip. A scrolled transcript no
  longer paints its last line on the composer or status row.

## [1.3.9] - 2026-12-18

### Fixed

- The profile feed reads SQLite on a worker thread that keeps each database
  open. The UI thread no longer stalls on the 15-second poll. If the worker
  fails, that poll falls back to the synchronous query.
- Stage writes the room file only after every visible turn has finished. A
  mid-turn update no longer rewrites the whole transcript.

## [1.3.8] - 2026-12-18

### Fixed

- A saved gateway dial target is reused when the gateway instance id changes.
  A failed ticket mint retries that target once. A dial that does not open
  within 3 seconds drops the cache and pays for `gateway attach` once. A
  restart no longer forces a full attach on every launch.
- Seated profiles open their hidden sessions in the background as soon as the
  room is online. The first message waits on that same create instead of
  starting a second one. Profiles stay asleep until they are actually addressed.

## [1.3.7] - 2026-12-18

### Fixed

- A stream token that stays on the same bubble row is painted in place. It no
  longer rebuilds the transcript frame, and unchanged streaming status no
  longer forces a render. Gateway frame bursts are polled about once per
  frame instead of every 60 ms. A new wrapped row, a tool card, or the end of
  the turn still takes the full layout path.

## [1.3.6] - 2026-12-18

### Fixed

- A composer glyph that does not change the draft's height is painted in place.
  It no longer asks Ink to rebuild the transcript frame. A height change, a
  slash menu, or any other room update still takes the full layout path.

## [1.3.5] - 2026-12-18

### Fixed

- Typing in the composer no longer rebuilds the room. The draft, caret, undo
  stack, and paste tokens live in a store rendered by `ComposerHost`. A glyph
  updates only that subtree. Stage is told when the wrapped row count or the
  slash-menu height changes, because those resize the transcript viewport.

## [1.3.4] - 2026-12-17

### Fixed

- The fast launcher `scripts/hermes-stage` now forwards `NODE_ENV` to the Ink
  host. It rebuilt the child environment from a fixed whitelist that omitted
  `NODE_ENV`, so `NODE_ENV=production hermes-stage` started Node without it and
  React loaded `react.development.js`. A launch with `NODE_ENV=production` now
  reaches the production React build.

## [1.3.3] - 2026-12-17

### Fixed

- The rail avatar block and the chat-bubble edge now use the same exact hex
  color per profile. Rail tabs carry the profile id, so the avatar color is
  computed from the same key as the bubble edge instead of the display name.
- Corrected the README rail note: sleeping profiles keep their dim empty-circle
  button, and selecting one shows its history without waking it.

## [1.3.2] - 2026-12-17

### Fixed

- A profile's chat-bubble edge now uses the same accent color as its rail avatar
  block, for member replies, mirrored feed speech, and persisted bubbles.
- Member sessions use a launch-unique `Group: <room> · <launch>` title. Reusing
  a previously titled `Group: <room>` session kept that session's frozen launch
  credentials, so after a config credential change the gateway refused the default profile's
  turns with `launch_credentials_unavailable`. Fresh sessions adopt the current
  config; reconnect mints a fresh title too.

## [1.3.1] - 2026-12-17

### Changed

- The `HOW TO USE` box is capped to the logotype width and uses 4 columns of 3
  rows when they fit without truncation, else 3 columns of 4 rows, then 2
  truncated columns, then 1 column. On a wide terminal the box fits inside the
  wordmark's 97-column, 6-row footprint.

## [1.3.0] - 2026-12-17

### Changed

- Every seated profile keeps its rail button while sleeping, so its profile lens
  and historical dialogue bubbles stay visible and reachable. A sleeping button
  renders the dim empty-circle state; selecting it shows that profile's history
  without waking it. `STAGE` keeps every stored bubble.

## [1.2.2] - 2026-12-17

### Changed

- The boot and title banner galaxy is stretched to the width of the
  `HERMES-STAGE` block-letter logotype and left-aligned with it when the
  logotype fits. Narrow terminals keep the native galaxy width, cropped when
  needed, and left-align it with the text fallback.

## [1.2.1] - 2026-12-17

### Fixed

- User bubbles with no recorded targets (bare `STAGE` messages persisted before
  lens targeting existed) are now attributed to the member who spoke most
  recently before them, matching the bare-message routing rule, instead of
  appearing in every profile lens. Before anyone has spoken
  they still appear in every lens; passes, machine rows, and mirrored feed
  bubbles do not count as speech.

## [1.2.0] - 2026-12-17

### Changed

- Profile lenses now show only user messages addressed to that profile (an
  explicit `@name` mention, or a bare `STAGE` message routed to it) and that
  profile's own replies. Room submissions record their resolved targets on the
  user bubble, so a bare message that went to the last speaker appears only in
  that member's lens. Older persisted user bubbles with no recorded targets stay
  visible in every lens.

## [1.1.2] - 2026-12-17

### Changed

- A successful bubble copy no longer writes a persistent `copied bubble` notice
  row; the checked `☑` icon is the confirmation. A failed copy still reports
  `copy failed`.

## [1.1.1] - 2026-12-17

### Changed

- The Stage root no longer re-renders once a second when the room is idle. The
  animation tick runs only while boot progress, a spinner, a streaming bubble,
  or a connecting blink is visible.
- Transcript derivation is memoized on its inputs: the lens, active set, tab
  order, transcript order, bubble heights, and timeline buckets are reused
  across renders. Bubble heights are cached per bubble object, so a STAGE/lens
  switch re-wraps only the bubbles whose displayed text changed.

## [1.1.0] - 2026-12-17

### Changed

- A bare message in `STAGE` now goes to the member who spoke last instead of the
  whole roster. A pass does not count as speech, and a room where nobody has
  spoken yet still falls back to the seated roster. Address every profile you
  want to message with `@name`; there is no broadcast address.

## [1.0.0] - 2026-12-17

### Added

- Bounded per-member room-dialogue catch-up. Each member turn receives only the
  room dialogue since that member's last turn, oldest first, under the 32K total
  and 8K per-message caps. Own replies, passes, machine rows, peer-DM bodies,
  process and cron output, command output, review summaries, and approval rows
  never enter another member's prompt.
- The version 1 room state persists a bounded dialogue recap and member cursors.
  Hidden gateway sessions are new on relaunch, so the first prompt is seeded from
  the restored dialogue recap. A room state written by 0.99.11 restores its bubbles
  and paste bodies intact.
- README and docs publish the 1.0 known limitations and the frozen CLI, state
  format, and `HERMES_STAGE_*` environment contract.

### Fixed

- When the 32K prompt cap is reached, the newest dialogue entries now survive and
  older entries are marked truncated; the member cursor advances only through
  entries actually included in the prompt.
- A 1.0 launch no longer overwrites a 0.99.11 room state before the gateway
  client has migrated its dialogue recap; the mount-time save waits for the
  connected client.
- Removed the unused `scheduleRoomStateSave` helper that could clear dialogue and
  member cursors.
- The 64 MB room-state budget counts UTF-8 bytes and reserves the dialogue recap
  and member-cursor payload before trimming bubbles.

### Changed

- `requires_hermes` is now `>=1.0.4`, the Hermes version exercised by the 1.0
  verification.
- The 1.0 support model is local verification: the local test suite, plugin
  validation, and the tracked pre-commit gate. The repository carries no GitHub
  test workflow.
- Corrected the resize, full-frame repaint, and relaunch-session claims in the
  documentation to match the live incremental renderer and local persistence
  boundary.
- Local test evidence for this cut: 248 tests pass with all environment-gated
  settings, zero failures, zero skips.

## [0.99.11] - 2026-12-16

### Added

- A successful bubble copy now briefly changes the `⧉` icon to a checked `☑`
  box, then restores the copy icon after about 1.2 seconds.
- A failed copy leaves the copy icon unchanged and still reports `copy failed`.
- The README now includes a privacy-censored room screenshot; private transcript
  and profile labels are pixelated.

## [0.99.10] - 2026-12-16

### Changed

- Replaced the flat year/month/day/hour timeline with a year/month/day tree. The
  selected year expands its months, the selected month expands its days, and
  unselected branches stay collapsed. Every day with a bubble is clickable.
- Removed the hourly timeline level.
- `PgUp` and `PgDn` now scroll by half a viewport, matching stock Hermes.
- The wheel now moves three rows per event at rest by default. Use
  `HERMES_STAGE_SCROLL_SPEED` to change the base. Stock acceleration and
  precision mode remain in place.

## [0.99.9] - 2026-12-16

### Fixed

- Removed the duplicate `MAX_STATE_MESSAGES = 400` default inside
  `persistence.mjs`. The module now defaults to no bubble-count cap, matching the
  live `MAX_STATE_MESSAGES = 0` setting.
- The 64 MB state byte budget remains the only history limit.
- A running Stage process keeps the old modules in memory; restart it after this
  release before judging the history or timeline behavior.

## [0.99.8] - 2026-12-16

### Fixed

- Opening a profile lens now polls that profile's feed immediately instead of
  waiting up to the 15-second feed interval.
- This removes the delayed appearance of profile feed bubbles when switching to
  a profile lens. Room bubbles are still loaded from persisted state at startup,
  not lazily per profile.

## [0.99.7] - 2026-12-16

### Fixed

- Profile lenses no longer filter user messages by target. Every `You` bubble is
  visible in `STAGE` and in every profile lens. Bot replies remain filtered to
  their own profile, and sleeping profiles still hide only the rail button.

## [0.99.6] - 2026-12-16

### Fixed

- Removed the 400-bubble history cap. `MAX_STATE_MESSAGES` is now `0`, so the room
  keeps the full transcript in memory and persistence. The 64 MB state byte budget
  trims only the oldest bubbles if the state file exceeds it.
- Frozen the timeline rail window after a bucket click or wheel. The year/month
  header rows are reserved, and clicking no longer recomputes the bucket window
  from the active transcript bucket, so the rail segment does not shift under the
  pointer.
- Kept sleeping-profile bubbles visible. Sleeping only hides the rail button; the
  `STAGE` transcript still renders every stored bubble.

## [0.99.5] - 2026-12-16

### Changed

- The galaxy now uses a radial gradient: the core is lightest, the outer edges
  are darkest, and the six theme colors interpolate smoothly between them.
- The `HOW TO USE` box now uses two columns of six short instructions. It falls
  back to one column on narrow terminals.

## [0.99.4] - 2026-12-16

### Changed

- The HERMES STAGE wordmark now uses a six-step gradient from lightest to
  darkest: `text`, `primary`, `accent`, `label`, `border`, `muted`.
- Removed the `one room, many profiles` tagline.
- Restored the `HOW TO USE` instruction box directly under the logo and removed
  the separate room-notes panel.

## [0.99.3] - 2026-12-16

### Added

- The title screen now waits for Space instead of auto-entering the room.
  `PRESS SPACE TO BEGIN` sits at the bottom of the card.
- Space dismisses the title screen and starts the room. The title banner is not
  re-added to the transcript after dismissal.

## [0.99.2] - 2026-12-16

### Added

- Centered a 64-column ASCII galaxy above the HERMES-STAGE title card, offset
  20 columns left of center. The galaxy comes from the MIT-licensed `galaxy`
  piece by @bas3line at ascii.rest.
- Narrow terminals crop the galaxy's sides instead of scaling it. The full frame
  stays undistorted. On terminals shorter than 44 rows, the boot card keeps the
  galaxy and wordmark and omits the notes and key panels.

## [0.99.1] - 2026-12-16

### Changed

- Rewrote the README and docs in direct prose. Removed the feature-tone filler,
  repeated lists, and marketing phrasing while keeping the operational details.
- Replaced the boot banner's long feature list with three room notes and a short
  key list. The narrow-terminal card now reads `HERMES-STAGE` and `one room, many
  profiles`. The wide wordmark carries a baseline dash between HERMES and STAGE.
- Changed boot progress to plain sentences: `Starting room (1/3): minting the
  gateway ticket. 4s`. The roster note now says other profiles join after the
  default profile connects.
- Added the banner subtitle `one room, many profiles`.

## [0.99.0] - 2026-12-15

### Fixed

- Expanded paste spans now enforce the 8,000-character and 8-chip limits, and
  collapsed chips are capped before submission. Paste bodies are stripped of
  incidental trailing newlines, so a trailing newline no longer drops the chip.
- Display chips survive mention normalization: the raw display is preserved and
  the rebuilt body is compared case-insensitively. Paste metadata is dropped when
  the chip cannot rebuild the sent body.
- Chips are atomic in the composer: Backspace or Delete removes the whole chip,
  typing inside a chip expands it first, and reset paths clear span and tokens.
- Slash commands and mentions are routed from the visible draft, not the expanded
  paste body. A paste containing `/foo` or `@name` no longer executes a command or
  wakes a profile.
- The composer and paste state are cleared only after a successful send, redirect,
  queue, or skill command. A failed send preserves the draft.
- Approval-card row budgeting now uses the rendered body width and counts wrapped
  header and hint rows.
- Member-prompt and paste-body truncation are grapheme-aware, including the total
  prompt cap.
- `turn.failed` status patches are applied after driver state, so the error glyph
  remains visible.
- A failed `session.resume` marks one member unavailable instead of aborting the
  whole discussion.
- Done bubbles render their final text even when stored parts contain only
  reasoning or tools.
- Persisted bubble text, parts, paste bodies, and total state size are bounded.
  Byte budgeting is linear, and done-bubble projection avoids cloning parts when
  the final text already matches.
- The submitted room body and redirect text are grapheme-capped at the prompt
  limit. Explicit `routeText` drives member routing, so an expanded paste body
  does not wake profiles.
- The ticket broker and cron watcher use bounded reads and size checks.
- Node launchers enforce Node 22.5+, matching the manifest and README.
- Documentation and module listings were reconciled with the live code.

## [0.98.3] - 2026-12-15

### Fixed

- Status-row focus and live tool indicators now have priority over the optional
  right label and are no longer evicted first. The tool label is compacted to a
  short chip so it remains visible at 100-120 columns without clipping model or
  context. The right label is dropped when fewer than 12 columns remain.
- `fmtProjectCwdBranch` enforces its maximum in display cells rather than
  JavaScript code units.
- Persisted paste bodies that exceed the cap now end with an explicit
  `… [paste body truncated]` marker instead of being silently cut.
- Room paste metadata is reconstructed from the display chip and compared with
  the sent body. A mismatched chip is replaced by the actual body, and that chip's paste
  bodies are dropped.
- Member-prompt truncation counts grapheme clusters, so a boundary cannot split
  a surrogate pair.

## [0.98.2] - 2026-12-15

### Fixed

- Removed the extra blank line at EOF from the seven files flagged by
  `git diff --check`.
- README composer keymap now lists Ctrl+P as the paste-chip toggle and Up/Down
  as prompt history; the missing `wrap-ansi` dependency is documented.
- `docs/configuration.md` no longer claims cron wake, profile feed, and transcript
  persistence were removed; the legacy section now describes the retired
  session-per-profile design.
- `docs/development.md` lists `stage/profile-feed.mjs` and `stage/ticket-broker.py`.
- The pre-commit version label now names `stage/stage-config.mjs`; the
  local-handle comment uses a neutral handle.
- Status-row duration, idle, and cache checks reserve stock maximum widths, and
  the panel bar keeps the focused name visible at the 41-column minimum.
- `profile-feed.mjs` treats an empty feed-state path as a no-op and writes feed
  state with owner-only modes.
- Clipboard xclip runs only when `DISPLAY` is set and receives a minimal env
  instead of the full process environment.
- Room paste metadata is filtered to labels present in the display text.

## [0.98.1] - 2026-12-15

### Fixed

- `turn-runner.mjs` now imports `pickRuntimeFields` and `pickUsageFields`; live
  `session.info` and `session.usage` frames merge into the runtime map again.
- Member prompt budgets are 32,000 total and 8,000 per message, with an explicit
  truncation marker. A 2,000-character paste is carried whole; a larger body is
  capped and marked instead of silently cut at 1,500 characters.
- Paste lifecycle snapshots now include tokens and span, so undo/redo restores
  both. Submit folds an expanded span back into a chip before sending. Ctrl+C
  clears paste state. New chips are inserted at their text occurrence so
  same-label chips keep their own bodies. History recall restores paste bodies
  from the stored bubble.
- Redirect echoes carry `display_text` and `pastes`, and the discussion receives
  the expanded body rather than the chip label.
- Paste bodies are capped at 8,000 characters and 8 chips, validated in the
  room payload, and bounded to 64,000 characters in persisted state.
- Unread replies no longer pin a profile awake indefinitely; only focused, busy,
  approval-holding, and outstanding cron profiles hold presence.
- The status row no longer counts the tool label or focus badge in the essentials
  width; model and context stay complete at 60 columns. The right label yields
  when it would render as a fragment.
- Horizontal wheel buttons 66/67 are ignored instead of scrolling vertically.
- Cron pending holds preserve the later deadline instead of shortening it.

## [0.98.0] - 2026-12-15

### Changed

- The focused data row now follows stock Hermes field order and disclosure gates:
  status, model with effort/fast, context usage, focus badge, context bar and
  percent, session duration, idle since, prompt cache live/cold, compressions,
  cache hit, latency, token rate, active subagents, resume hint, and dev credit
  spend, then Stage-only queue and capacity labels. The right label uses the
  session title or the stock project/cwd/branch label and yields width before the
  tail. Battery, voice state, live session count, background-process count, and
  the delegation HUD are stock app-local fields Stage does not receive; they are
  omitted rather than fabricated.
- `session.info` runtime capture now keeps `project`, and model labels are
  truncated so context and the right label cannot be crushed.

## [0.97.2] - 2026-12-15

### Changed

- Transcript wheel scrolling now matches the stock Hermes TUI. One wheel event
  moves one row at rest, sustained native wheels ramp through the stock 40 ms
  window, xterm.js hosts use the stock decay curve with a carried fractional
  row, and a modifier-held wheel is precision mode at one row per 16 ms frame.
  `HERMES_TUI_SCROLL_SPEED` / `CLAUDE_CODE_SCROLL_SPEED` sets the base step.
- New `stage/wheel.mjs` module holds the wheel and precision-wheel state.

## [0.97.1] - 2026-12-15

### Fixed

- A cron-woken profile no longer loses its report to the fixed wake hold
  expiring first. A 10-second pending sweep reads each profile's cron store and
  extends the hold while a job is inside the lead window or still outstanding,
  with a bounded 20-minute late window. A two-minute grace after the job clears
  lets the report land. Unread replies also keep the profile awake until the lens
  is viewed, so a delivered response is not hidden by a sleeping tab.

## [0.97.0] - 2026-12-15

### Added

- Large pastes of five or more lines, or 2000 or more characters, are collapsed
  into a `[[ … N lines … ]]` chip in the composer, matching the stock Hermes TUI.
  The chip body is kept whole and sent to the model; the room bubble shows the
  compact chip. `Ctrl+P` expands the chip into editable text or folds the edited
  span back into a chip. The composer value and paste tokens are ref-backed, so
  a paste immediately followed by a key or submit uses the current draft.
- New `stage/paste.mjs` module holds the chip label, span tracking, token
  expansion, and the stock collapse thresholds.

### Fixed

- The `⧉` copy icon now sets the system clipboard. The `xclip` call passed its
  input with `stdio: 'ignore'`, which discarded stdin and cleared the clipboard
  instead of copying; it now uses a pipe for stdin and carries `DISPLAY` through
  to the child process. OSC 52 remains the fallback for remote or tmux terminals.

### Changed

- `Ctrl+P` now toggles a paste chip instead of recalling prompt history, matching
  stock Hermes. Prompt history remains on Up/Down when the draft has no line to
  move to.

## [0.96.2] - 2026-12-14

### Changed

- The STAGE timeline overflow markers are now plain `▲` and `▼` glyphs instead
  of numeric bucket counts. A click on a year, month, day, or hour bucket selects
  that bucket, highlights its row, and dims the other timeline rows.
- Timeline clicks now pass the bucket index through the hit area and map it to
  the bucket's transcript index, so the selected row and the jump target stay
  together.

## [0.96.1] - 2026-12-14

### Fixed

- The transcript and dialogue bubbles grow with the terminal width. The
  90-column bubble cap and the remaining 120/100 caps on the approval card,
  banner help, and feature panels were removed. `useWindowSize` recomputes the
  layout, and a live resize from 80 to 120 columns redrew the transcript,
  composer, and data row at the new width.
- Rendering is incremental again for ordinary refreshes. Ink writes only changed
  lines, and the explicit full-screen clear on every resize was removed, so
  widening the terminal no longer blanks the frame. Ink clears only when the
  terminal shrinks or loses rows. PTY checks at 120 columns and after a Tab view
  switch showed no stale cells.
- The Stage body no longer subtracts the right rail from its width twice.
  `bodyWidth` now fills the area between the profile rail and the terminal edge,
  and the transcript is that body minus the right rail. The composer, data row,
  rules, and panel bar therefore span the terminal instead of leaving a rail-wide
  strip unused. A regression test asserts the width sums across wide and narrow
  terminals.
- `bubbleLineBudget()` now ignores the streaming display string for done bubbles,
  matching the renderer, which passes `null`; it also reads a top-level diff from
  the part's `text` field. The peer-DM machine rewrite is used for the height key
  and calculation, so the virtual window matches the frame for done bubbles with
  diffs and peer-DM summary rows.
- The composer reserves one display cell for the cursor block, so a draft ending
  on a full row no longer clips the character being edited.
- The fixed-chrome budget no longer floors the menu at eight rows or the
  transcript viewport at three. On a short terminal with a long draft, an open
  menu is bounded or hidden so the bottom rule and status row stay inside the
  frame.
- Cron wake polls the just-woken profile explicitly instead of relying only on
  the active-profile set, which may not yet reflect the wake.
- `stage/ticket-broker.py` restarts its `tickets --serve` child once when the
  gateway refuses a ticket, so a gateway restart no longer leaves a stale child
  holding the lock and forcing the full CLI fallback for up to an hour.
- `stage/ticket-broker.py` sets a five-second read timeout on every accepted
  connection, so one same-user client cannot hold the broker open by connecting
  and never sending a request line.
- The broker socket and lock names are shortened to avoid the `AF_UNIX` path
  limit on long profile homes. The security doc no longer claims the existing
  state directory is always `0700`; it notes the broker creates it `0700` only
  when absent, while the socket itself is `0600`.

## [0.96.0] - 2026-12-14

### Added

- `stage/ticket-broker.py`: a warm broker that keeps one
  `hermes gateway tickets --serve` child for the profile home and serves later
  launches a fresh host-scoped ticket over an owner-only Unix socket. The first
  launch starts the broker in the background; once the broker is warm, the ticket step takes
  milliseconds instead of another full Hermes CLI plugin-loader pass. The broker
  exits after an hour of idle time and never logs or stores tickets.
- `layoutComposer()` and a wrapped composer renderer. A large draft is wrapped
  into rows, the window follows the cursor, and the visible composer row count is
  part of the fixed-chrome budget so it never pushes the status row or bottom
  rule off-screen.

### Changed

- The composer, data row, and panel bar now use the full content width; the
  previous 96-column and 100-column caps were removed. The layout reflows on a
  terminal resize.
- Cron wake holds a profile through the scheduler lead plus the hold window and
  polls its feed immediately, so the report is not missed between wake and the
  next feed interval. A cron report keeps the tab visible for two more minutes.
- The transcript height cache now keys on the transcript width as well as the
  bubble width.

### Fixed

- Dialogue bubbles no longer clip while scrolling. `bubbleLineBudget()` now uses
  the same `wrap-ansi` rule Ink applies (`trim: false`, `hard: true`), counts the
  ambient metadata row, accounts for the reasoning prefix and the inner padding,
  and skips hidden text parts when a diff is displayed. The virtual window
  height and the rendered frame height now match.

## [0.95.0] - 2026-12-14

### Added

- `scripts/hermes-stage` fast launcher. It resolves the profile home, install
  root, and Stage environment, prints one startup line, and execs the Ink host
  directly. It skips the Hermes CLI plugin loader, which was the dominant startup
  cost. Profile plugins are not disabled: member turns are served by the gateway,
  which loads each profile's plugins, so `commands.catalog` and `slash.exec`
  remain available.
- A pinned year/month header in the STAGE timeline. The current year and month
  remain visible at the top of the rail while the day/hour window scrolls below.

### Fixed

- The timeline no longer loses its year and month context when the transcript is
  at the bottom and the bucket window starts at a recent day or hour.
- The pinned header rows are clickable and jump to the year or month bucket.

## [0.94.0] - 2026-12-13

### Changed

- Split `stage/plugin-room.mjs` into `stage/room-protocol.mjs` (constants, runtime
  field projections, mentions, budgets, and prompt assembly),
  `stage/room-event-store.mjs` (sequence, cursor, bounded event log, subscribers),
  `stage/discussion-scheduler.mjs` (round loop and bounded/stop settlement), and
  `stage/turn-runner.mjs` (per-profile turn serialization, admission binding,
  stream frames, final text, and fallback receipts). `PluginRoom` delegates to
  these modules and keeps its public methods. Definitions moved verbatim; no
  behavior change.

## [0.93.0] - 2026-12-13

### Changed

- Extracted the gateway grant/client, environment constants, room model, boot
  chrome, hosted-room hook, and Stage root component from `stage/entry.mjs` into
  `stage/gateway-client.mjs`, `stage/stage-config.mjs`, `stage/stage-model.mjs`,
  `stage/stage-chrome.mjs`, `stage/hosted-room.mjs`, and `stage/stage-app.mjs`.
  `entry.mjs` is now the bootstrap and test re-export surface. Definitions moved
  verbatim; no behavior change.
- The pre-commit version gate now reads `STAGE_VERSION` from
  `stage/stage-config.mjs`, the new release surface.

## [0.92.0] - 2026-12-13

### Changed

- Extracted the dialogue bubble, approval card, scrollbar/timeline/blank columns,
  and clipboard helpers from `stage/entry.mjs` into `stage/bubble.mjs`,
  `stage/approval-card.mjs`, `stage/scroll-columns.mjs`, and
  `stage/clipboard.mjs`. Definitions moved verbatim; `entry.mjs` re-exports the
  helper names local tests import. No behavior change.

## [0.91.0] - 2026-12-13

### Fixed

- `/stop` now cancels the discussion and prevents later responders from starting,
  instead of only interrupting the currently active turn.
- `/continue` resumes a bounded discussion from its paused round and responder
  with one fresh message budget.
- Reconnect now clears stale gateway sessions, active turns, approvals,
  discussions, pending frames and turn chains. The roster metadata is refreshed
  after a restart; a changed profile set asks for a Stage restart.
- Tool and diff cards now have accurate line budgets, a capped diff display with
  an omitted-lines marker, and a height cache keyed by bubble parts.
- Tool activity state is normalized from the stage and stream shapes, with
  stale tools cleared at settle or failure.
- Tool summaries and inline diffs are stripped of ANSI before storage.
- The status row now suppresses session-age duration when the profile is idle,
  and the queue count is derived from queued activity rows.
- The room event log is bounded, settled discussions are pruned, seen and
  finalized turn ids are capped, and member prompts have a total character cap.
- Small terminals are guarded before layout, and the timeline, menu, rail and
  status row shrink safely.
- Copy reports failure when neither OSC 52 nor `xclip` succeeds.
- `HERMES_STAGE_RECONNECT_MAX` now controls the retry limit.

### Removed

- Dead `boundedRoomDelta`, `shouldRefreshRuntime` and `modelForDisplay` helpers.

### Changed

- Approval documentation now records the optional `profile` routing field.
- Per-bubble copy is documented as implemented; arbitrary app-level text
  selection remains unimplemented.

## [0.90.0] - 2026-12-13

### Changed

- `stage/entry.mjs` now composes the rail, status board, composer, text
  utilities, click-area hook, and tool labels from dedicated modules.
- The moved helpers remain re-exported from `entry.mjs` so existing tests and
  callers keep the same surface.
- No UI behavior change is intended in this release; the extraction is
  mechanical.

## [0.89.0] - 2026-12-13

### Added

- A per-profile member-turn queue so a skill turn, room round, and redirected
  prompt cannot race the same hidden session.
- A shared click-area hook for the rail, scrollbar, timeline, approval choices,
  and bubble copy icons.

### Changed

- The transcript model is split into `stage/transcript-model.mjs`; command
  catalog and parser helpers are in `stage/commands.mjs`; roster helpers are in
  `stage/room-members.mjs`.
- Capacity helpers are display-only; the unused admission queue and occupancy
  probe are removed.
- The automation and cold-wake modules are retired; profile-feed owns feed
  classification and the hosted room owns presence.

### Fixed

- Duplicate late member frames are ignored; finalized turn ids are tracked.
- Transcript height caching keys on the full display text, avoiding collisions.
- Click hit testing is measured in one place, replacing per-component offset
  math.

## [0.88.3] - 2026-12-13

### Fixed

- Lens-view gap and timeline-placeholder cells are written as non-breaking
  spaces, so stale timeline glyphs are overwritten instead of remaining as a
  one-cell rail artifact.
- Terminal resize triggers a full viewport erase and rerender. This follows the
  documented Ink resize workaround for stale physical cells that the virtual
  diff cannot see.

## [0.88.2] - 2026-12-13

### Fixed

- The scrollbar is now the far-right column, with the STAGE timeline immediately
  to its left and a fixed gap on both sides. Content borders and panel icons are
  no longer adjacent to the scrollbar and cannot read as a broken rail segment.
- The same right-rail layout is reserved in profile lens views.

## [0.88.1] - 2026-12-13

### Fixed

- The right rail keeps the same width across STAGE and profile lens views, so a
  view switch no longer moves the scrollbar column.
- Stage uses a full-frame repaint instead of incremental line diffing. That
  clears stale Ink cells left by a view or layout change, including the
  intermittent scrollbar rail segment.

## [0.88.0] - 2026-12-13

### Added

- Stage-local `/queue <prompt>` support. The prompt is submitted as the member's
  next turn, which queues behind a live turn. Queue `list` / `edit` / `rm` /
  `move` / `clear` remain profile-chat-only.
- A clickable `⧉` copy icon on each dialogue bubble. Copy uses OSC 52 and
  `xclip` when a display is available; `DISPLAY`, `WAYLAND_DISPLAY`, `XAUTHORITY`,
  and `DBUS_SESSION_BUS_ADDRESS` are now passed to the Stage host.
- A STAGE-only hierarchical year > month > day > hour timeline on the right of
  the transcript. Clicking a bucket jumps to that point; the wheel over the
  timeline scrolls its window.
- A visible transcript scrollbar that is clickable and draggable.
- Bounded concurrent JSON-RPC calls per gateway connection and reconnect with
  exponential backoff after a socket close.

### Changed

- Sleeping profiles are hidden from the profile rail until they are awakened by
  a mention, focus, turn, or cron wake.
- `STAGE` is fixed at the top of the rail with a one-row spacer before the
  profile buttons; profile buttons remain vertically adjacent.
- `STAGE` no longer renders an avatar block.
- The transcript is now a virtual window instead of a tail capped at eight
  screens, so timeline jumps can reach the full stored history.
- Mouse-wheel transcript scrolling moves two lines per notch.
- A slash command that returns a `send` directive is submitted as a member turn
  instead of being logged as a machine row.
- Slash commands for one profile are serialized.

### Fixed

- A queued turn no longer copies one resume reply into every active row on the
  same profile session, which could render the same reply several times.
- Profile-feed SQL excludes assistant rows from hidden `Group:` sessions even
  when the gateway stores them with `source = 'local'`.
- The transcript scrollbar thumb math no longer allocates a line array
  proportional to the full transcript length, which caused a Node heap OOM on a
  long stored room.
- Mouse tracking is disabled on SIGINT, SIGTERM, SIGHUP, SIGQUIT, SIGABRT,
  uncaught exceptions, and unhandled rejections, so a crash does not leave the
  shell echoing SGR mouse sequences.
- Clicking a timeline bucket jumps the transcript but locks the timeline rail in
  place; the rail no longer re-centers and shifts its tree columns on every date
  click.
- The right rail reserves the same width in STAGE and profile lens views, so
  switching to a lens does not shift the scrollbar column and leave a stale Ink
  rail segment behind.

## [0.87.0] - 2026-12-11

### Changed

- The profile rail no longer paints a forced black fill. Inactive buttons, scroll
  markers, and the rail column leave the background unset, so they use the same
  terminal surface as the transcript, composer, and panel bar. The active button
  still paints its whole three-row frame `#262626`.

## [0.86.0] - 2026-12-11

### Changed

- `STAGE` is a room button at the full rail content width. Profile buttons are
  indented by two columns and narrower by that same amount, so their right edges
  stay aligned with the room button. A later room kind, such as a team, uses the
  same full-width treatment. The gap between the rail and the transcript is three
  columns at 70 columns and wider, two columns from 50, and one column below that.

## [0.85.0] - 2026-12-11

### Changed

- The profile rail status glyph now sits at the far left of each button, before
  the colored avatar block. The rail width is reduced to roughly half its previous
  width: 14 columns at 100 columns, scaling to 18 columns on wider terminals.
  Each button is about half as wide as before, and the five-cell label slot keeps
  `STAGE` legible.

## [0.84.1] - 2026-12-11

### Fixed

- Cron wake is restored for every roster profile, including sleeping profiles
  outside the rail window. `CronWatcher` scans all roster profiles and wakes every
  due job in the lead window, not only active profiles. Feed polling remains
  active-profile bounded. This corrects the active-profile cron limitation in
  0.84.0.

## [0.84.0] - 2026-12-11

### Changed

- Profile feed polling now runs only for active profiles: the default profile,
  the focused profile, profiles visible in the rail window, and awake profiles.
  Sleeping profiles outside the visible window no longer open their `state.db` at
  startup or on every feed interval. A profile's latest public feed row is loaded
  on its first activation. This keeps feed work bounded when the roster reaches
  hundreds of profiles.
- Cron wake was incorrectly limited to active profiles in this release; 0.84.1
  restores all-profile cron wake. The gateway still runs the job itself.

## [0.83.0] - 2026-12-11

### Changed

- The profile rail pitch is reduced from four rows to three by removing the spacer
  row between buttons. Terminal rows are integral, so this is the closest safe
  step to the requested one-third reduction; an exact 2.67-row pitch is not
  representable. Buttons now touch, and every row of a three-row button selects
  that profile. Scroll markers remain non-clickable.

### Added

- The profile rail scrolls with the mouse wheel when the pointer is over it.
  Wheel up and wheel down move the rail window by one profile without moving the
  selection cursor. The window clamps to the roster, and auto-follow resumes when
  the cursor or lens changes. Arrow keys continue to move the rail cursor and
  auto-scroll the window when the roster is taller than the frame.

## [0.82.0] - 2026-12-11

### Added

- A left profile rail replaces the bottom tab row. `STAGE` is the first item;
  every profile is a framed three-row button with a deterministic `██` avatar
  block, a status/unread/approval glyph, and a one-row dead gap. Clicking a
  button activates that profile and paints the whole button (`#262626`); gap and
  scroll-marker rows are not clickable. The rail scrolls in whole buttons when
  the roster is taller than the frame, and click hit-testing uses absolute
  `measureElement` coordinates.
- The focused profile data row now reads the gateway's `session.info` and
  `session.usage` frames. It shows model and reasoning effort, context usage,
  latency, token rate, cache hit, compressions, active subagents, totals,
  capacity, credit spend, thinking, active tool, queued count, and focus. The row
  is width-budgeted; `/statusbar [on|off|top|bottom]` controls its placement.
- The profile `/` menu lists executable gateway commands and plugin quick rows
  in addition to profile skills. Stage-only `/statusbar`, `/quit`, and `/stop`
  are prepended; registry command output is rendered as a machine row tagged
  with the command.
- The `@` menu includes the stock context references `@diff`, `@staged`,
  `@file:`, `@folder:`, `@git:`, `@url:`, and `@session:`.
- The composer restores the stock readline keymap: Ctrl+A/E, Ctrl+U/K, Ctrl+W,
  Alt+D, Alt+B/F, Ctrl+Z/Y, Ctrl+P/N, Home/End, Ctrl+Backspace/Delete, Ctrl+D,
  and Tab-to-accept. Undo/redo and prompt history are ref-backed; bracketed paste
  and CRLF are normalised.
- `PluginRoom` caches `session.info` / `session.usage` fields per profile and
  refreshes the focused profile's runtime on the status interval.

## [0.81.0] - 2026-12-10

### Changed

- The transcript now sorts completed and in-progress dialogue bubbles together by
  their stored timestamp. A streaming reply is no longer pinned below every
  completed bubble, so a later user message cannot appear above an earlier
  in-progress reply. The windowed tail budget uses the same display text that is
  rendered for both completed and streaming bubbles.

## [0.80.0] - 2026-12-10

### Changed

- Local bot-to-bot DM deliveries are no longer painted as the raw
  `Background Process Finished: …` row. A `process_complete` row whose command
  runs `bots/dm_delivery.py --run-delivery` now resolves the recipient from
  `--profile-home`, `peer dm`, or the delivery outcome, and renders a dim,
  centred `<sender> messages <recipient>` line. The command and the private DM
  reply body are hidden; other background-process and delegation notices keep
  their existing ambient rendering.

## [0.79.0] - 2026-12-08

### Removed

- Transcript bubble collapsing is gone. Completed bubbles always render their full
  frame, with no `▾` / `▸` toggle marker and no clickable bubble hit area. Clicking
  a completed row no longer collapses or re-expands it. The collapsed preview row,
  the collapsed line budget, the `collapsedBubbles` state and the bubble click
  registration were removed.

## [0.78.0] - 2026-12-07

### Changed

- Completed transcript bubbles render expanded by default. This reverses the
  v0.76.0 default-collapsed behavior; clicking a completed bubble still collapses
  it to its timestamped one-line preview, and clicking again expands the full
  frame.

## [0.77.0] - 2026-12-07

### Added

- Gateway `review.summary` frames are shown as dim `review` room rows, mapped to
  the profile whose session produced them. Newly learned or updated skills and
  memories are therefore visible in `STAGE` and in that profile's lens.
- A global `skills.changed` signal bumps a catalog revision so an open profile
  skill menu reloads without restarting Stage.
- Submitting in a profile lens while that profile is responding calls
  `session.redirect` with the live `execution_generation`, so the profile stops its
  current response and resumes from the typed correction. A rejected redirect is
  retried as a new prompt only when the gateway reports `delivered: false`.
- Ctrl+C clears a non-empty draft, interrupts the busy profile in the current lens,
  or exits when no profile turn is live. `/stop` in a profile lens interrupts only
  that profile and seals its partial reply with `*[interrupted]*`. Ink's default
  Ctrl+C exit is disabled so Stage owns this path.

## [0.76.0] - 2026-12-07

### Added

- Completed transcript bubbles default to collapsed rows showing a local timestamp,
  speaker and preview. Clicking a row toggles the bubble open or closed; expanded
  bubbles show the full frame and a collapse marker. The visible transcript is
  ordered by bubble timestamp so scrolling follows message time. Collapsed rows are
  budgeted at two rows; a peer-summary machine row is budgeted as ambient.
- The active profile tab paints a background one shade brighter than the tab row.
- The `STAGE` room row is clickable across its full row width.

### Changed

- Profile lenses now show only user messages aimed at that profile and that
  profile's own replies. Messages between other profiles are excluded.
- A member reply that relays to peers still pulls them into the next round, but its
  own profile lens renders a dim `💭 messaged <peers>` thought summary instead of
  the relay body. `STAGE` keeps the full relayed message.
- Removed the obsolete `HERMES_STAGE_PEER_BODIES` body-hiding path.

## [0.75.0] - 2026-12-07

### Added

- Profile tabs now have a `/` skills menu. Typing `/` in a profile lens opens that
  profile's own skill catalog (from the gateway `commands.catalog` reply), ranked
  like stock Hermes browsing: most-used first, then name. Selecting a row inserts
  the skill command into the composer; submitting it resolves the skill through
  the gateway's `slash.exec` and submits the expanded skill payload as that
  profile's next turn. The menu is profile-scoped and does not list the launch
  profile's skills when a sibling profile is active.
- `PluginRoom.submitSkill()` resolves the skill for one member session and runs a
  single skill turn without peer rounds, so a skill invocation does not broadcast
  into the room.

### Changed

- Approval cards are vertically centered in the terminal: the card's visible box
  sits on the middle row, with the transcript viewport above it and a spacer
  below it keeping the composer, status board and tab row on the last rows. The
  previous bottom-of-transcript placement is retained as the fallback when the
  terminal is too short for the centered split.

## [0.74.0] - 2026-12-06

### Changed

- Profile tabs now reorder by last speech: the profile that most recently
  communicated sits leftmost. Profiles that have not spoken keep their frozen
  roster order behind the spoken ones, and keyboard/arrow cycling follows the
  same order. The room roster itself is not mutated; the order is a render-time
  projection.

## [0.73.1] - 2026-12-06

### Changed

- A profile in the `connecting` state now shows a blinking yellow orb in both the
  tab indicator and the status board, instead of an animated yellow spinner. The
  tab indicator keeps a fixed three-cell slot so the tab row does not shift between
  frames. The spinner remains reserved for queued work.

## [0.73.0] - 2026-12-06

### Added

- When profile tabs overflow the row, the `‹` and `›` scroll arrows are now
  clickable. A click moves the tab window one profile at a time without changing
  the active lens; the auto-follow that normally keeps the selected tab visible
  is suppressed after a manual arrow click so the window stays where it was put.
- `nextTabScroll()` clamps the manual scroll position to the available tabs and
  is covered by unit tests.

## [0.72.0] - 2026-12-06

### Changed

- Awake profile tabs show a grey filled orb (`●`) instead of a blank slot.
- Sleeping profile tabs use dim grey text rather than the theme text color, and
  the profile-tab row now paints a black background so the dim labels stay
  legible without following a light terminal theme.
- The sleeping tab keeps its empty circle (`○`) indicator.

### Fixed

- Removed the tab label's dependency on the skin `completionBg`; the tab row is
  black regardless of the skin, so asleep names no longer blend into a light
  background.
- The pre-commit changelog gate no longer fails on a large staged changelog:
  `grep -q` now reads from a here-string instead of a `printf` pipe, avoiding
  SIGPIPE under `pipefail`.

## [0.71.0] - 2026-12-06

### Added

- Sleeping profile tabs show an empty circle (`○`) indicator instead of a blank
  slot, so asleep is visible at a glance.
- Profile tabs have a separate cursor: arrow keys highlight a pending tab,
  Enter opens it on an empty composer, and the scroll window follows the cursor.
  Clicking a profile tab or the `STAGE` row activates it.
- Bubble headers carry a local `YYYY-MM-DD HH:MM` timestamp; ambient machine rows
  and peer markers also carry the stamp.
- Terminal mouse tracking is always on: profile tabs, the `STAGE` row and
  approval choices are clickable. There is no runtime toggle. Native terminal
  drag selection is not available; app-level selection and copy are a future
  feature.
- The composer accepts multiple lines with `Ctrl+J`, `Alt+Enter`, or a trailing
  backslash plus `Enter`; `Enter` still sends.
- Approval cards are scoped to the member's own lens, not shown over another
  profile, and their choices are clickable. A green `!` on a tab marks a pending
  approval. The command wraps inside the card instead of being cut off.
- Queued profiles use the animated spinner in green; connecting profiles use the
  animated spinner in yellow. The busy status board/active tab remains yellow.

### Changed

- Arrow keys over the tab row are selection-only; they no longer call
  `switchView`, clear unread, or reload the lens transcript.
- The busy indicator in the status board and active tab is a solid yellow orb;
  streaming bubbles keep their animated dots. Queued uses a green spinner and
  connecting uses a yellow spinner.
- Approval acknowledgements are transient (about three seconds) and clear only if
  no newer notice replaced them. A successful hosted approval removes its card
  optimistically.
- Room state writes are debounced to 1 s; the in-memory log is capped at 400
  bubbles; gateway event bursts are batched into one poll per ~60 ms; presence
  wakes are no-ops when the member is already awake. The dead legacy `useRoom`
  block was removed.
- `scripts/hermes-catalog-pr.sh` now builds the catalog PR body from the
  release's `CHANGELOG.md` section instead of a hardcoded note, so the PR
  always describes the version it pins.

### Fixed

- Sleeping profile labels are rendered in the theme's text color against their
  tab background (with a black/white fallback when contrast is low), so the name
  stays visible on light skins instead of blending into the background.
- Approval Enter detection accepts `key.return`, `key.enter`, and any `\r` / `\n`
  inside a mixed input chunk. Arrow sequences in the same read are counted first,
  and the selection is ref-backed, so Down+Down+Enter selects the highlighted
  choice instead of the stale default. The approval branch now uses the card for
  the active lens, so Enter answers the visible card, not another profile's.
- Completed bot bubbles take the finalization event's timestamp, so a reply is
  stamped when it completes rather than when its turn started.
- The active tab now renders its indicator glyph in the indicator color instead
  of inheriting the active tab text color.
- `execution_generation` is coerced with `Number(...)` in `PluginRoom.syncApprovals`,
  `PluginRoom.approve`, and the legacy approval entry builder; numeric strings are
  accepted while missing or non-numeric values still fail.

## [0.70.0] - 2026-12-01

### Security

- The capacity broker no longer reads any profile's `.env` directly or resolves
  `key_env` from it. `stage/profile-capacity.py` binds the profile's own scope through
  the public `agent.secret_scope` API, reads `key_env` with `get_secret`, and probes
  `/props` only for local/LAN endpoints, sending the key as a bearer token for that
  request only. The key is never printed, cached, or returned to Stage. Remote
  endpoints are skipped. The probe falls back to one slot, and every redirect is refused.
  This supersedes the 0.68.6 broker's `.env` read.

### Added

- A boot progress frame. While the room starts, the frame shows the current step
  and elapsed seconds: `⠋ starting room… [1/3] minting the gateway ticket · 4s`.
  The steps are the gateway ticket, the gateway connection and roster seating.
- The gateway dial target (url, protocol and ticket subprotocol prefix) is cached
  per profile home in `hermes-stage-grants.json`. Later launches and reconnects
  mint only the host-scoped ticket; the gateway `instance_id` validates the cache
  and a restart falls back to the full `gateway attach` path. This removes one
  CLI call from the normal startup and from reconnects.

### Changed

- `connectRaw()` accepts an optional phase callback so the boot frame can report
  ticket / connecting / roster.
- Editing plugin files changes PM's plugin input stamp, so the first launch after
  a plugin update can run a dependency sync. The docs now say to run
  `hermes pm install` once after a plugin change.

### Verified

- Live: the boot progress line was observed during ticket mint, the room rendered
  after it, and the grant cache was written to the Stage state directory and
  reused on the next launch.
- Grant path timing: full attach plus ticket 12.9 s; cached ticket only 6.3 s.

## [0.69.0] - 2026-12-01

### Added

- Member turns stream their reasoning and tool activity into the room bubble
  instead of appearing only when the turn settles. A turn row now collects, in
  order: a dim `💭` reasoning line (`reasoning.delta` / `thinking.delta`), the
  existing `🔧` tool card (`tool.start` / `tool.complete`), and the final reply
  (`message.delta` / `message.complete`). The shared projection lives in
  `stage/turn-parts.mjs`, so text, reasoning and tool parts are one bubble rather
  than duplicate rows.
- Gateway frames are bound by `admission_id` (from the frame stamp or the
  payload). A reply to one queued prompt can no longer be attributed to another
  member turn on the same profile session; frames that race `prompt.submit` are
  replayed once the receipt arrives.
- Reasoning display is enabled explicitly: the member session runs
  `config.set show_reasoning=on` so the gateway actually publishes
  `reasoning.delta`.
- A silent pass is visible. A member that passes, or returns an empty reply with
  no tool activity, renders a `(pass)` marker instead of vanishing; a tool-only
  turn keeps its bubble.

### Changed

- The turn deadline is configurable and defaults to 30 minutes instead of a hard
  five minutes (`HERMES_STAGE_TURN_TIMEOUT_MS`); a timeout interrupts the member
  session and reports the configured duration.
- Active turns are keyed by turn id rather than profile, and the status board
  reports the current tool and queued state.
- Cron-session assistant rows in the profile feed are classified as cron reports
  (`⚙ cron · <job>`) instead of untagged bot speech.

### Fixed

- A stale `hosted room: not connected` notice is cleared once the room is online.
- Profile-lens targeting trims trailing `:` / `.` after an `@name`, so
  `@name:` still routes to that member.

### Testing

- The release was verified against the live gateway: a real member turn emitted
  `message.start`, `reasoning.delta`, `thinking.delta`, `tool.generating`,
  `message.delta`, `tool.start`, `tool.complete` and `message.complete`, all
  stamped with one `admission_id`, and a live `hermes stage` session rendered the
  reasoning line, the terminal tool card and the final answer in a single bubble.

## [0.68.9] - 2026-11-30

### Fixed

- The status board no longer prepends the launching skin's icon to non-default
  profiles. The icon was inherited from the default/launch skin, so each non-default
  row showed a stray leading glyph (`🖥️ 🌱`) before the name; it could render as a
  letter in some terminals. Only the primary/default row keeps the skin icon.

## [0.68.8] - 2026-11-30

### Changed

- Profile lenses now keep only user messages aimed at that profile. A bare `STAGE`
  message stays in `STAGE` instead of appearing in every profile tab. `STAGE` still
  shows the full room.
- This corrects the 0.68.7 all-lens user-message retention.

## [0.68.7] - 2026-11-30

### Changed

- Profile lenses keep every user message, including untargeted room messages, so a
  user message no longer disappears when switching tabs.
- Peer-addressed replies keep their body in a profile lens by default with a gray
  `<sender> → <recipient>` marker; `HERMES_STAGE_PEER_BODIES=0` hides the body. The
  marker stays left-aligned instead of being centred as an ambient machine row.
- Alignment is explicit: user bubbles and peer-initiator bubbles sit left, ordinary
  bot replies sit right, and ambient machine notices remain centred.
- Hidden peer markers render as a gray label without an empty speaker header.
- The pre-commit design-sync gate now checks the workspace design document's plugin
  version and requires it to be committed, not only newer than the code, and it
  covers both Stage JavaScript and Python sources.

## [0.68.6] - 2026-11-30

### Security

- Capacity is read by a **plugin-local, profile-scoped broker**. `stage/profile-capacity.py`
  runs inside one profile's own home, reads only that profile's top-level `model:` block,
  resolves that profile's own `key_env` from that profile's `.env`, probes only that
  profile's endpoint, and returns only `{slots, ctx, model, base_url}`. Stage never receives
  a credential and never reads a profile's config or `.env`.
- Stage's host environment is allowlisted (no provider secrets); `host-grant.py` gives the
  documented Hermes CLI the same minimal environment. Removed the whole-file config reader
  (`profile-config.mjs`) and its test; no dead credential-adjacent path remains.
- Remote endpoints are not probed without a profile credential; a local endpoint can still
  be probed unauthenticated. Failure degrades to the conservative one-slot gate.

### Changed

- `probeCapacity` is no longer called by Stage; the broker supplies capacity and model
  metadata. `probeOccupancy` remains the unauthenticated, display-only `/slots` read.
  The status board updates non-default model labels from the broker after startup.
- Public-surface git gates reject private topology names and private design-note
  markers in staged content, commit messages, and pushed trees; `.githooks/commit-msg`
  applies the commit-message half of the gate.
- `scripts/pr-text-gate.sh` applies the same private/local marker gate to manually
  written PR bodies and comments; `scripts/hermes-catalog-pr.sh` applies it to its
  generated catalog body.

## [0.68.5] - 2026-11-30

### Security

- Capacity and occupancy probes are now **unauthenticated**. The hosted-room path no
  longer resolves `key_env` from the launching profile's environment or root `.env`,
  so a launch-profile credential can never be sent to another seated profile's
  endpoint. The legacy `registerCapacity` path and `probeOccupancy` stop reading the
  provider `api_key` as well. `resolveEnv`/`envCache` and the `key_env` field were
  deleted; probes fail closed to the one-slot label.
- Home and install-root resolution use the allowlisted public helper
  `hermes_constants.get_hermes_home` instead of the bare `HERMES_HOME` / `HERMES_REAL_HOME`
  guesses; Stage's state path honors `HERMES_STAGE_HOME` then `HERMES_HOME`, with no
  `$HOME/.hermes` fallback.
- Disclosure corrected: the plugin sends unauthenticated probes to each profile's
  configured model endpoint (which may be remote) but reads and transmits no API
  credentials.

### Fixed

- Unit tests now assert `probeCapacity` / `probeOccupancy` send **no** `Authorization`
  header, and that `readModelConfig` no longer surfaces `key_env`.

## [0.68.4] - 2026-11-30

### Added

- Peer-send indicator: a member reply that names another member is rendered in a
  profile lens as a gray `<sender> messaged <recipient>` row instead of a bubble, so
  the peer send is visible without the body. `STAGE` keeps the full body, and
  `HERMES_STAGE_PEER_BODIES=1` publishes the body in lenses too. The room log carries
  `peer_targets` / `peer_names` on `message.member`.

### Fixed

- A handle glued to sentence punctuation (`@name:`, `@name.`) now resolves. The name
  resolver trims trailing `:`/`.` instead of swallowing them into the token, which
  previously made a mid-sentence mention route to nobody (a user typing `@name:` fell
  back to the whole room).
- A settled approval card no longer lingers in the UI. Approvals are re-read at turn
  end and dropped for that session, and dropped on `/stop` or turn cancellation, so a
  resolved prompt cannot keep painting an "Approve for session" card over every view.

### Internal

- The peer indicator row is projected at render time by `displayBubble()` (exported
  from `stage/entry.mjs`), so it is unit-tested without a terminal; the room log
  keeps the reply body untouched.

## [0.68.3] - 2026-11-30

### Changed

- `stage/host-grant.py` no longer imports Hermes internals (`pm.environments`,
  `hermes_cli.gateway_runtime_attach`, `hermes_cli.gateway_client`). It now mints the
  ticket through two documented CLI surfaces: `hermes gateway attach --json --start`
  for the dial URL, then `hermes gateway tickets --serve` with purpose `interactive`
  for the host-scoped ticket. `interactive` is the grant that may select every profile
  the gateway serves, so the room's multi-profile behavior is unchanged — a
  profile-bound `gateway attach` ticket is refused with `profile_mismatch` for any
  sibling profile. `HERMES_STAGE_HERMES_BIN` overrides the CLI path when `hermes` is
  not on `PATH`. This clears the catalog rule-9 private-core-import warning.

## [0.68.2] - 2026-11-30

### Fixed

- Approval cards could not be answered in the plugin-owned room. The driver
  built the card from `approval.pending` and replied with the legacy payload
  (`request_id`), which the gateway's canonical `approval.respond` contract
  refuses with `4001 invalid_params` (`fields: ["request_id"]`); pressing Enter
  just re-sent the invalid request. Cards are now projected from the
  `session.resume` prompt table (which carries `prompt_id` and
  `execution_generation`) and answered with the canonical key set
  (`session_id`, `execution_generation`, `prompt_id`, `choice`). A resolved
  card is withdrawn from the UI immediately instead of waiting for the next poll.

## [0.68.1] - 2026-11-29

### Changed

- Room events now notify the Stage UI immediately through `PluginRoom.subscribe()`.
  The old 2 s UI poll is reduced to a 15 s backstop. In the isolated append-to-UI
  benchmark the observation latency dropped from **2003.9 ms to about 1.1 ms**.
- `@all` / `@everyone` broadcast addressing was removed. A bare message in `STAGE`
  is the room-wide path; profile mentions are `@name` only.

## [0.68.0] - 2026-11-29

### Changed

- Stage now owns the hosted room in the plugin instead of using the gateway's
  `groups.*` room. One host-scoped gateway ticket serves every profile; member
  turns use `session.create {profile}`, `prompt.submit {profile}`, and
  `session.resume {profile}`. The roster is therefore not capped at six and no
  sharding is used.
- The room driver owns the log, rounds, responder planning, and a message budget
  that scales with the roster (`max(10, members × 3)`).
- Approvals are polled with `approval.pending` and answered with
  `approval.respond`; `/stop` interrupts active member sessions.

### Fixed

- `member.unavailable` events render as a machine row instead of silent drops.
- The room poll cursor is separate from the append sequence, so newly appended
  events are not skipped.

## [0.67.2] - 2026-11-29

### Fixed

- `member.unavailable` events now render as a machine row. Room preparation
  failures (for example, an over-large roster rejected by the gateway) were
  previously dropped silently, so a send could look unanswered.

## [0.67.1] - 2026-11-29

### Added

- A plugin-side presence layer for the hosted room. The default profile is awake;
  every other member starts asleep (`not-ready`, dim tab). Focus, a mention, a
  member turn, or a due cron job wakes it, and a cron wake falls back asleep after
  the hold window once the member is idle.
- The profile feed is back on the hosted path: public Bot Chat speech, cron
  reports, and background-process / delegation notifications are mirrored into
  the Stage room from each profile's `state.db`. Hosted `Group: <room>` replies are
  excluded because the room log already carries them.
- Gateway-delivered cron posts (`message.user` with a `cron:` / `cron-notice:`
  actor) render as machine rows with a `⚙ cron · <job>` tag, deduplicated against
  the state.db feed copy.
- The status board resolves each non-default profile's model from its
  `config.yaml` model block, and probes its endpoint for the `cap n/n serial`
  label.
- Local room-transcript persistence is restored; restored bubbles from profiles
  that are not seated in the current room are dropped.

### Changed

- `groups.state` member activity now distinguishes `queued…` from `streaming…`,
  and a pending approval keeps its member awake.
- Docs no longer claim that cron and public profile speech are unmirrored; the
  hosted room plus plugin-side layers now carry them.

## [0.67.0] - 2026-11-14

### Changed

- Stage now runs on the gateway's durable hosted-room API. It creates or adopts
  one room with `groups.create` instead of opening a fresh `Hermes Stage Room`
  session for every roster profile on each launch; relaunching reuses the room
  and the hidden `Group: <room>` member sessions.
- Room traffic moved to `groups.send` with `groups.log` / `groups.state` polling.
  `/stop` and `/continue` map to `groups.stop` / `groups.continue`, and approvals
  are delivered from `groups.state` pending actions to `groups.approve`.
- The per-profile feed, cron watcher, per-profile reconnect, capacity gates and
  local room persistence are retired for the hosted path; the room log is
  gateway-owned.
- A missing or retired room answers `permission_denied` / `invalid_params`, so the
  client falls back across `stage-room` and `stage-room-2` through `stage-room-5`.
- Room rosters are frozen at creation, so adoption now compares the stored member
  set with the current profile set. A generation created with fewer profiles is
  left intact and the next generation is used, instead of silently seating only
  the original speakers.

### Removed

- Per-launch `Hermes Stage Room` session creation, which repeated a room session
  in the session list each time Stage started.

### Tests

- Hosted-client suite covers create/adopt, log polling, send, stop/continue,
  approval routing, and missing or retired room handling; the full local suite
  passes.

## [0.66.8] - 2026-11-14

### Changed

- Ambient automation chatter (background-process completion, async delegation
  completion, diagnostics) now renders as a full-width, centred row with no bubble
  frame and no speaker label. A cron job's output is attributed to the profile that
  delivered it, so it keeps a normal bubble with the `⚙ cron · <name>` tag.
- Bubble alignment is decided by the turn's recorded intent (`asksPeer`) rather than
  by re-scanning bubble text for a peer mention at render time. A bot bubble that
  names a peer in passing no longer flips sides.

### Tests

- Added alignment tests: user and peer-addressing bubbles left, ordinary replies
  right, ambient chatter centred and unbordered, machine-row wrapping and padding.

## [0.66.7] - 2026-11-14

### Fixed

- A long room no longer costs a full transcript layout on every frame. The transcript is
  windowed to the visible tail (viewport plus the current scroll offset, capped at eight
  screens); scrolling up pulls older bubbles in as needed.
- The 400 ms animation tick now requires real work — a live turn, a tool/thinking entry,
  or a bubble still arriving. The old gate treated any non-terminal status string as
  streaming, so a profile parked at `connecting…` kept the tick alive indefinitely and
  re-laid out the whole room for a spinner nobody needed. Pure connecting states tick at
  1 s, and an idle room does not tick at all.

### Tests

- Added coverage for the bubble line budget and the tail-window selection (newest kept,
  contiguous slice, budget filled, empty room).

## [0.66.6] - 2026-11-14

### Changed

- Cron job output is rendered as readable room text instead of a dim machine side note.
  The `[Cronjob "<name>" output …]` transport header is stripped and replaced by a dim
  `⚙ cron · <name>` tag, so a delivered brief or digest keeps normal text color and the
  profile's border.
- Other automation kinds — background-process completions, diagnostics, delegation
  notes, auto-continue — remain dim side notes. Cron reports are still classified as
  automation: they never count as an expected bot turn and never trigger peer rounds.
- The profile speech feed applies the same split: a cron notification row from a
  profile's `state.db` becomes a readable bubble tagged `⚙ cron · <name>` instead of a
  gray machine note, while assistant speech keeps its previous rendering.

### Tests

- Added regression coverage for cron-report detection, transport-header stripping, and
  the machine-flag split between report bubbles and notice bubbles.

## [0.66.5] - 2026-11-14

### Fixed

- Cold-mention wake failure no longer references the connection-effect-scoped `dead`
  variable; the live/dead guard now uses a hook-level ref.
- Profile feed excludes assistant `(pass)` rows from speech and cursor seeding.
- Profile feed resets legacy unversioned cursor state so stale cursors cannot skip the
  latest eligible event.
- Profile feed no longer hard-codes a gray border for normal speech; machine notes
  remain gray.
- Profile feed clears error dedupe after a successful cursor seed so a later distinct
  error is reported.
- Duplicated profile-feed eligibility SQL is centralized in one filter.
- Plugin manifest now verifies that `node:sqlite` actually imports, not only the Node
  version.

### Tests

- Added regression coverage for `(pass)` exclusion, pass-row cursor seeding, state
  migration, feed speech/machine border behavior, and cold-wake success/failure paths.

## [0.66.4] - 2026-11-13

### Changed

- Plugin manifest description is neutral and describes lazy profile loading, cron wakes,
  and mirrored public speech/notifications instead of the removed `@everyone` routing.
- Manifest Node check now requires Node 22.5+, matching `node:sqlite` and the package
  engine declaration.

## [0.66.3] - 2026-11-13

### Changed

- Public sanitization hook now rejects fixed profile counts and optional local
  project/crew names from an ignored `.private-sanitize.txt` denylist. The public hook
  itself stays neutral; local names are not published.
- Scrubbed local-name examples from `CHANGELOG.md`, `docs/using-stage.md`, and the
  profile-feed comment.
- Developer docs describe the local denylist and the public/neutral boundary.

## [0.66.2] - 2026-11-13

### Fixed

- Bot replies containing `@Name` now wake a cold profile and route the turn to it.
  Previously only already-connected peers were triggered, so a bot-reply mention did
  not wake a cold profile. Tab, picker, and shift-arrow focus still do not wake.

### Verified

- Real scratch Stage: asking the default profile to wake a named profile produced the
  mention; the named profile connected and began a turn with tool calls. The old
  bot-chat credential error did not recur on the new Stage session.

## [0.66.1] - 2026-11-13

### Fixed

- Pinned the runtime requirement to Node 22.5+ for `node:sqlite`; README and
  getting-started docs now match the engine declaration.
- Profile feed seeds from the latest feed-eligible public row instead of the newest
  row of any kind, so a newer tool or Stage Room row no longer skips a recent
  notification or speech item.
- Profile feed surfaces database errors once per profile instead of silently
  disabling the feed; it also uses a SQLite busy timeout and atomic state writes.
- Cron notification prefix stripping handles job names containing quotes.
- Sleeping profiles are not disconnected while an approval or queued prompt is
  pending.
- Machine notes now render neutral gray (`gray`/ANSI 90), matching the documented
  dim-grey behavior, instead of the theme’s orange `t.muted`.
- The interrupted-turn marker survives repeated serialization after restore.
- `@focus next`/`@focus prev` now wakes the selected profile; tab/shift-arrow focus
  still only changes focus.
- Feed polling starts from a stable profile key rather than restarting on every
  roster status update.

### Verified

- Local suite: 71/71 tests pass, including new feed tests and the interrupted-marker
  regression test.
- Live mock: first-run feed showed the latest eligible speech despite a newer tool
  row; `@focus next` opened a second connection; machine notes captured as
  `\x1b[2m\x1b[90m` neutral gray.

## [0.66.0] - 2026-11-13

### Added

- Public profile speech feed: Stage reads non-default profiles’ `state.db` and mirrors final
  assistant speech and cron notification text into the shared room. Tool rows, failed turns,
  private user prompts, hidden rows, and Stage Room duplicates are skipped.
- Profile speech and notification deliveries mark the profile unread, showing the blue tab
  indicator. Cron notification machinery prefixes are stripped.

### Verified

- Scratch profile DB: assistant speech and cron notification rows included; tool rows,
  failed turns, Stage Room rows, and private user prompts excluded.
- Live Stage mock: profile speech appeared in the room and Bot 01 showed the blue `●`;
  a live cron notification rendered as a dim machine note with its prefix removed.
- Duplicate polling produced no duplicate bubbles. 66 existing tests pass.

## [0.65.0] - 2026-11-13

### Added

- Automation deliveries mark the profile unread at completion, so its tab shows the blue
  `●` indicator when the profile is not the current lens.
- Leaving `STAGE` returns to the last selected profile lens. A cold selected lens keeps
  its own name in the panel header and composer instead of falling back to the default.

### Verified

- Automation mock: a delivered automation note produced a blue `●` on the tab.
- Navigation mock: viewed Bot 01, left to STAGE, then Tab returned to the Bot 01 lens with
  `focus Bot 01`.
- 66 local tests pass.

## [0.64.2] - 2026-11-13

### Fixed

- Mention parsing now accepts trailing punctuation after a handle: `@Name,` routes to
  only that member instead of falling back to a room broadcast. The lookahead permits
  any non-handle character after the name.

### Verified

- Mock: `@bot-01, hello` created a second connection and the room state recorded
  `targets: ['Bot 01']` only.
- 66 local tests pass.

## [0.64.1] - 2026-11-13

### Fixed

- Sleeping profiles now use an explicit neutral gray instead of the theme's `t.muted`
  (which was orange). The `○` marker was removed; cold tabs/menu rows are gray and dim.
- A focused sleeping profile's status row is gray and non-bold rather than yellow.

### Verified

- Mock terminal output: cold tabs render with `\x1b[2m\x1b[90m` and no `○`; 66 tests pass.

## [0.64.0] - 2026-11-13

### Changed

- Tabbing across profile lenses and selecting a profile from the picker now only move
  focus; they no longer wake a cold profile.
- `@focus <name>` and mentions are the explicit wake actions; a due cron job can also
  wake a profile.
- Sleeping profiles render dim/grey in tabs, the profile picker, and the status board.

### Verified

- 15-profile mock: startup 1 connection; Tab left it at 1; picker selection left it at 1;
  explicit `@focus bot-01` raised it to 2.
- 66 local tests pass.

## [0.63.0] - 2026-11-13

### Added

- Automation events are now rendered as dim grey side notes in the room instead of being
  filtered out. This covers cron/internal notifications, process completions, and similar
  automation kinds.
- `stage/automation.mjs` classifies automation payloads and builds the dim-note bubble.

### Changed

- Automation notes are not treated as normal bot turns; they do not trigger peer rounds
  or increment unread counts.
- Hidden context-compaction rows remain skipped.

### Verified

- A mock gateway sent an `internal_notification` automation message while Stage was open:
  the room showed `Cron report delivered` and the report text as dim grey lines with ANSI
  dim/colour styling.
- 65 local tests pass.

## [0.62.0] - 2026-11-13

### Added

- Lazy profile registry: only the default profile connects at startup. Other profiles
  wake on focus, mention, or a due cron job; a message to a cold profile waits until it
  is ready.
- Non-LLM cron watcher (`stage/cron-watch.mjs`): reads each profile's `cron/jobs.json`,
  wakes the profile shortly before its next due job, holds it for five minutes, and
  releases it while idle. It never calls a model or runs the cron job.

### Changed

- Removed the eager startup fan-out that bootstrapped every profile at once.
- Removed the unused connection-pool helper.

### Verified

- 15-profile mock: one connection at startup; a second profile woke only after
  `@focus`; a due cron job woke a profile without focus.
- 62 local tests pass.

## [0.61.0] - 2026-11-13

### Removed

- `@everyone` / `@all` broadcast addressing. Room messages now reach only awake
  profiles; cold profiles are not woken by a broadcast. Bot prompts no longer teach
  the broadcast form.

### Changed

- Bare `STAGE` messages address the currently awake profiles only.

## [0.60.0] - 2026-11-13

### Changed

- Approval dialog command text is capped to the rows available on screen; overflow is
  marked with `… N more lines` instead of silently disappearing. The dialog's choices remain
  visible.
- The profile picker is height-budgeted (up to 12 rows) with a scrollbar, so it stays
  on screen and its options remain reachable. The picker and command menu close when
  an approval arrives, prioritizing the approval dialog.

### Verified

- 80×24 mock UI run: picker showed 12 rows with composer and tabs still visible; a
  long approval showed a truncation marker, all four choices, and the bottom chrome.

## [0.59.0] - 2026-11-13

### Added

- Idle status refresh: the focused bot's `session.info` is polled every 15 s
  (5–60 s via `HERMES_STAGE_STATUS_REFRESH_MS`) so the model/context row stays
  current without waiting for a turn. Streaming, queued, offline, and placeholder
  bots are skipped.

### Repository

- Removed the local-only test file from published Git history; history was rewritten
  and force-pushed. Tests remain local-only and are enforced by hooks.

### Verified

- 60 local tests pass.
- Mock gateway idle run recorded initial + two periodic `session.info` calls.

## [0.58.0] - 2026-11-13

### Fixed

- A reconnect attempt that failed before the socket opened rejected an internal
  promise with no listener and crashed the process. The promise now has a handler,
  and the attempt is retried by the backoff loop.

### Verified

- Real gateway restart: both bots reconnected and created fresh sessions.

## [0.57.0] - 2026-11-13

### Added

- Interrupted-turn persistence: a bubble still streaming when the room is saved is
  stored as an interrupted completed bubble and restores with a `· interrupted`
  marker instead of a spinner that can never finish.

## [0.56.0] - 2026-11-13

### Added

- Bounded profile-connection pool, default 4 (maximum 8), configurable via
  `HERMES_STAGE_CONNECT_PARALLEL`. Reduces cold-start wall time for a large roster.

## [0.55.0] - 2026-11-13

### Added

- Live occupancy-aware admission: Stage checks `/slots` before admitting a turn and
  defers while another client occupies every slot (2 s retry, 60 s cap, then submits
  with a notice).

## [0.54.0] - 2026-11-13

### Fixed

- Idempotent RPC reads (`session.info`, `client.capabilities`, `approval.pending`)
  retry once on transport errors and surface failures instead of swallowing them.
  Writes are never retried.

## [0.53.0] - 2026-11-13

### Fixed

- The status board no longer collapses when no bot resolves; it renders a
  placeholder row and falls back to the configured model.

## [0.52.0] - 2026-11-13

### Added

- Bounded reconnect after a gateway restart or socket drop: exponential backoff,
  fresh session creation, and room re-registration.

## [0.51.0] - 2026-11-13

### Added

- Capacity-aware turn admission and serial fallback so a room message never floods
  the model endpoint. Slot count is probed and cached; one slot is reserved for
  other clients.

## Earlier releases

Earlier versions predate this changelog; their changes are recorded in Git history.
