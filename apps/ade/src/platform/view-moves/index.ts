import { invoke } from "@tauri-apps/api/core";

import type { ViewMove, ViewMoveLog } from "../../ports/view-moves";

/** Moves waiting for the shell, which takes no more in one call; more are counted as dropped. */
const WAITING = 64;
/** How long moves gather before one call writes them, so a run of them costs one write. */
const GATHER_MS = 1000;

/**
 * The view's moves through the shell, which appends them to a bounded log. A move that finds the
 * queue full, or that the shell could not write, is counted, and the next call reports the count.
 */
export function shellViewMoves(): ViewMoveLog {
  let waiting: ViewMove[] = [];
  let dropped = 0;
  let gathering = false;
  const write = () => {
    gathering = false;
    const moves = waiting;
    const missed = dropped;
    waiting = [];
    dropped = 0;
    invoke("record_view_moves", { moves, dropped: missed }).catch(() => {
      dropped += missed + moves.length;
    });
  };
  return {
    record(move) {
      if (waiting.length < WAITING) waiting.push(move);
      else dropped += 1;
      if (gathering) return;
      gathering = true;
      setTimeout(write, GATHER_MS);
    },
  };
}
