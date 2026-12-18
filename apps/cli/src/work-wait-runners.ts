// The run waits a work room still has to look at (pli_48ffcee4). A runner writes its exit once,
// before its record changes, and never runs again, so a wait whose exit was read needs no second
// read while its files stay. Without this, each look read the exit of every wait kept for
// HANDED_WAIT_KEPT_DAYS, which grows with history (rule_e340d7b8).
import {
  listHandedRuns,
  stopHandedRunner,
  type HandedRunFiles,
  type HandedRunnerStop,
} from "./work-wait-files.js";

const nameOf = ({ itemId, sinceMs }: HandedRunFiles): string => `${itemId}-${sinceMs}`;

export class HandedRunners {
  /** Per repository, the waits whose program is known to have ended, among those still listed. */
  readonly #ended = new Map<string, Set<string>>();

  /**
   * The waits whose files this host keeps and whose end is not known yet. What is known is kept
   * only for waits still listed, so a removed wait is forgotten and the memory stays bounded.
   */
  async live(root: string): Promise<HandedRunFiles[]> {
    const runs = await listHandedRuns(root);
    const listed = new Set(runs.map(nameOf));
    const ended = this.#ended.get(root);
    if (ended === undefined) return runs;
    for (const name of ended) if (!listed.has(name)) ended.delete(name);
    return runs.filter((files) => !ended.has(nameOf(files)));
  }

  /** Asks the runner to stop, and keeps a wait whose program ended out of later looks. */
  async stop(root: string, files: HandedRunFiles): Promise<HandedRunnerStop> {
    const stopped = await stopHandedRunner(root, files);
    if (stopped === "ended") {
      const ended = this.#ended.get(root) ?? new Set<string>();
      ended.add(nameOf(files));
      this.#ended.set(root, ended);
    }
    return stopped;
  }
}
