// What starts work loads as soon as the interface does, in a chunk of its own, so the start screen's
// JavaScript stays within its budget.
import { VIEW_UNAVAILABLE, viewChunk } from "../../../chunks";
import { refusalWords } from "./refusal-words";
import type { startWork } from "./start";
import { useStartStore } from "./store";

// A start begins only once the words of a refused one have loaded or failed to load.
const part = viewChunk(() =>
  Promise.all([import("./start"), refusalWords.load()]).then(([module]) => module.startWork),
);

void part.load();

let waiting = false;

/**
 * Runs `start` with what starts work: in the press itself once that has loaded, else as soon as it
 * has, once however often the person presses meanwhile. When it could not load, nothing leaves the
 * card, and the start screen says so with the code.
 */
export function whenStartLoads(start: (begin: typeof startWork) => void): void {
  const state = part.state();
  if (state.kind === "loaded") {
    start(state.view);
    return;
  }
  if (waiting) return;
  waiting = true;
  void part.load().then((begin) => {
    waiting = false;
    if (begin === null) useStartStore.setState({ error: { code: VIEW_UNAVAILABLE, stage: null } });
    else start(begin);
  });
}
