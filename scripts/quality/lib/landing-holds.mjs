// Ends the holds of a head that a landing verified on the newest `main` (ADR-1214). A hold asks for
// exactly that (ADR-0786), and it refuses the merge of the head's own pull request until it ends.
import { settleGate } from "./ci-main-moved-gate.mjs";
import { completeHold, requiredChecksOf } from "./ci-main-moved-holds.mjs";
import { RUN_ENDED } from "./landing-verdict.mjs";

/**
 * Completes the open holds of `head` with the pass of `runUrl`, which verified it on `main`. Returns
 * when the last hold of `head` ended, which is `now` for one it completed, or null when none did.
 * `mainHead()` is read after the holds, so a hold of a newer `main` stays.
 */
export async function endHolds({ api, repository, mainHead, head, main, runUrl, now, log }) {
  const { checkRuns, holds } = await requiredChecksOf(api, repository, head);
  const open = holds.filter(({ status }) => status !== RUN_ENDED);
  if (open.length === 0) {
    const ends = holds.map(({ completed_at: at }) => Date.parse(at)).filter(Number.isFinite);
    return ends.length > 0 ? Math.max(...ends) : null;
  }
  if ((await mainHead()) !== main) return null;
  const summary = `A landing of this head alone passed on \`main\` at ${main} (ADR-1214).`;
  for (const hold of open)
    await completeHold(api, repository, hold, { conclusion: "success", runUrl, summary });
  await settleGate({
    ...{ api, repository, headSha: head, checkRuns, settled: open, runUrl, log },
    verification: "success",
  });
  return now;
}
