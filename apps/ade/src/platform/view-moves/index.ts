import { invoke } from "@tauri-apps/api/core";

import type { JumpShown, ViewMove, ViewMoveLog } from "../../ports/view-moves";

/** Entries waiting for the shell, which takes no more in one call; more are counted as dropped. */
const WAITING = 64;
/** How long entries gather before one call writes them, so a run of them costs one write. */
const GATHER_MS = 1000;

/**
 * The view's moves, and the times "Jump to latest" showed, through the shell, which appends them to
 * a bounded log. An entry that finds the queue full, or that the shell could not write, is counted,
 * and the next call reports the count.
 */
export function shellViewMoves(): ViewMoveLog {
  let moves: ViewMove[] = [];
  let jumps: JumpShown[] = [];
  let dropped = 0;
  let gathering = false;
  const write = () => {
    gathering = false;
    const brought = { moves, jumps, dropped };
    moves = [];
    jumps = [];
    dropped = 0;
    invoke("record_view_moves", brought).catch(() => {
      dropped += brought.dropped + brought.moves.length + brought.jumps.length;
    });
  };
  const add = <Entry>(waiting: Entry[], entry: Entry) => {
    if (moves.length + jumps.length < WAITING) waiting.push(entry);
    else dropped += 1;
    if (gathering) return;
    gathering = true;
    setTimeout(write, GATHER_MS);
  };
  return {
    record: (move) => add(moves, move),
    jumpShown: (shown) => add(jumps, shown),
  };
}
