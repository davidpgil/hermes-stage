Compared with the previous tagged release, v1.6.4.

Rooms and scale

- Every profile is its own thread. A mention builds a group thread, capped at 4 members.
- A room registry stores rooms. `/stage rooms` lists them and switches the active room. Each room keeps its own transcript.
- Member prompts carry a folded summary plus only the dialogue addressed to that member. Idle sessions are evicted, and wakes are rate-limited.
- The membership cap stays at 8. `list_members` is how a profile sees the rest of the roster.
- `--prompt-size` shows the per-turn prompt ledger. `--activity` shows the all-profile strip. `--board` shows the board strip.

Swarm and Kanban

- `/stage swarm` offers a swarm when a message looks like multi-step work. Named profiles do the work. The coordinator synthesizes in the Stage session and is not dispatched as a worker.
- A dispatched worker shows a bee and stays awake. Board events land in that profile's thread. Heartbeats stay off the transcript.
- Delegated work shows a leaf. The leaf panel has a composer that steers the child. Finished leaves stay in a history panel. Nested leaves appear as sub-rows.
- `/board comment` steers a card. One `delegated` row and one `cron` row sit under each profile. A click opens the list, and a second click opens that job or card. A manual cron job shows as the muscle glyph and the word manual until it is opened.

Rail and notifications

- The rail orders threads by the latest speech. A notification from a thread you are not viewing floats to the top and does not jump again when you click it.
- One mark slot, never blank. Order: green `?` for an approval on any thread, a blue circle only after a reply finishes, bee or leaf, then braille for stopping, streaming, queued, and waiting, then the error, connecting, asleep, and ready circles.
- A click does not replace a live mark with the idle circle. Bee and leaf own the slot. The profile name carries the turn color.

Composer and exit

- `/` in the room lists that profile's commands, skills, and the Stage commands. `/exit` sits with `/quit`.
- `@` completion uses the gateway path listing. A failed send can be retried with `/retry`.
- Ctrl+C leaves the alternate screen, turns mouse tracking off, and shows the cursor before the process exits.

Reliability

- A second Stage process exits instead of opening another gateway socket. Quit and a dead terminal abort that socket.
- Switching threads reuses the gateway connection and no longer marks an in-flight turn as interrupted. A thread you leave keeps its running turn.
