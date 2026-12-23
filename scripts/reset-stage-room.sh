#!/usr/bin/env bash
# Clear Hermes Stage's locally persisted room transcript files.
# Usage: ./scripts/reset-stage-room.sh [thread-id]
set -euo pipefail

HOMEDIR="${HERMES_STAGE_HOME:-${HERMES_HOME:-$HOME/.hermes}}"
STATE_DIR="$HOMEDIR/state"
THREAD="${1:-}"

if [ -n "${HERMES_STAGE_ROOM_STATE:-}" ]; then
  echo "Cleared Stage room state: $HERMES_STAGE_ROOM_STATE"
  rm -f "$HERMES_STAGE_ROOM_STATE" "$HERMES_STAGE_ROOM_STATE.tmp"
  exit 0
fi

shopt -s nullglob
if [ -n "$THREAD" ]; then
  files=("$STATE_DIR/hermes-stage-room-${THREAD}.json")
else
  files=("$STATE_DIR"/hermes-stage-room*.json)
fi

cleared=0
for state in "${files[@]}"; do
  echo "Cleared Stage room state: $state"
  rm -f "$state" "$state.tmp"
  cleared=1
done
if [ "$cleared" -eq 0 ]; then
  echo "No Stage room state under $STATE_DIR"
fi
