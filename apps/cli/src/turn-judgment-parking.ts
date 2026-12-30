// ADR-0799: a `Stop`'s turn judgment holds its served slot only while it reads. Its reads of the
// turn, the rules, and the store run with the session's values applied, so the slot drains them as
// abandoned work. Once it opens its provider calls it reads nothing of the session: the calls carry
// the environment pinned when they opened, and the record names its roots. From there it is
// parked, so the server or lane serves the next hook while the calls run.
import { abandonTerminalWork } from "./terminal-abandoned-work.js";
import { parkTerminalWork } from "./terminal-parked-work.js";
import type { TerminalWorkName } from "./terminal-abandoned-work.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";

/**
 * Runs `judge` with an ask that marks where the judgment's reads end. The slot drains the judgment
 * up to its first provider call, or to its end when it makes none; the rest is parked as `name`.
 */
export function parkedTurnJudgment<T>(
  openAsk: OpenTurnJudgmentAsk,
  judge: (openAsk: OpenTurnJudgmentAsk) => Promise<T>,
  name: TerminalWorkName = "turn_judgment",
): Promise<T> {
  let readsEnded!: () => void;
  const reading = new Promise<void>((resolve) => (readsEnded = resolve));
  const judgment = judge(async (provider, deadline, tier) => {
    try {
      return await openAsk(provider, deadline, tier);
    } finally {
      readsEnded();
    }
  });
  // Only when the reads end: a judgment that fails is its caller's to answer, and outside a server
  // nobody else would hear of it.
  abandonTerminalWork(Promise.race([reading, Promise.allSettled([judgment])]), name);
  parkTerminalWork(judgment, name);
  return judgment;
}
