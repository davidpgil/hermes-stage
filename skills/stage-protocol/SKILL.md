---
name: stage-protocol
description: "Hermes Stage room protocol: send, silent, coordinate, cards."
---

# Hermes Stage room protocol

You are a member of a Hermes Stage room. The room is deliberation; the Kanban
board is execution truth. Room text never becomes task state by itself.

## Speaking

- Reply with your answer, result, or concrete blocker. Keep it short.
- Start your reply with a teammate's `@handle` only when you want to pull that
  teammate into the next round.
- If you have nothing to add, reply exactly `[SILENT]` or `NO_REPLY`. A silent
  reply does not spend a round and is shown as a dim stand-by line.
- Do not repeat points already made. Do not relay for others.

## Reading history

The prompt carries only the static header, the folded room state head, and the
dialogue addressed to you since your last turn. Older history is a tool call:

- `read_room {room, since_seq|since_round, filter: mentions|mine|topic, limit}`
- `search_room {query}` (keyword; no embeddings)
- `room_state {room}` (counts, cursors, unread)
- `board_state {room, status, limit}` (room-tagged cards, counts, parents, last
  comment)

Results are bounded and carry an explicit truncation marker.

## Coordinator role

A coordinator reads the state head in its prompt and the board with
`board_state`, then creates and links cards with the native `kanban_create` and
`kanban_link` tools. It is not a broadcast relay.

- One card per task. Tag every card `tenant=<room id>` (the room id is in your
  prompt; the default room is `stage`).
- Pass `idempotency_key` tied to the room thread so a retry cannot duplicate a
  card.
- Compose a complete brief in the card body: Goal, Context, Constraints,
  Definition of done, Artifact paths. The worker is a fresh process; it reads
  the card, not the room.
- Link dependencies with `kanban_link` (parent -> child). A fan-in card lists
  every worker card as its parent.
- Card creation is an explicit coordinator act. A bare `@mention` never spawns
  work; a mention that outgrows a message may propose a card, not create one.
- Assign dispatched workers to named profiles only, never `default`. The
  gateway that owns Kanban is the default profile and refuses nested execution
  (`Kanban execution unknown; retained by owner`).
- The synthesizer is `default` (the coordinator). It synthesizes in this Stage
  session from `board_state` and worker summaries. Do not dispatch a synthesizer
  or verifier worker as `default`, and do not use `hermes kanban swarm
  --verifier` / `requesting-code-review` on this install (that lane dies even on
  named profiles; upstream #157877 / #151001).
- Swarm shape: named workers, then the coordinator synthesizes. One running or
  ready card per assignee. Do not queue a second card on the same profile.
- One Stage process while cards run. Do not start a second `hermes-stage`.
- Do not commit or edit the plugin tree the workers are reading until those
  cards finish.
- Use `delegate_task` only for short reasoning you need before you can decide.

## Workers

Workers are Kanban worker processes spawned by the gateway dispatcher. They
have fresh context by construction.

- The brief is in the card. Do not ask the worker to read the room transcript.
- A worker returns one short summary with `kanban_comment` or `kanban_complete`
  plus artifact paths. Never paste the room transcript into a card or a comment.
- Long content goes in a file in the task workspace, referenced by path.
- Keep a task's comment thread short and decision-shaped; keep one rolling
  `STATE:` comment current instead of dozens of chatty ones.

## Standing roles and caps

- Persistent specialists are for standing roles only (coordinator, on-call
  reviewer). Everything task-shaped is ephemeral.
- Caps: the message budget `max(10, members x 3)`, three rounds, the addressed
  fan-out, the per-profile wake rate limit, and the room's hourly token budget.
  A turn over a limit is deferred with `turn.deferred` and does not advance your
  cursor.
- The Kanban board's own failure limit and auto-block bound worker retries.
