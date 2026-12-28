// ADR-1060: the repeated mistakes of one window of `lervo agent memory report`: the kept verdicts,
// and, when asked, the judge's answers to the corrections that have none.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  countRepeatOutcomes,
  measureRepeatedMistakes,
  type RepeatedMistakes,
} from "@lervo/repository-knowledge";
import { readRepeatOutcomes } from "@lervo/repository-knowledge-runtime";

import { REPEATED_MISTAKE_BASELINE_ASKING } from "./repeated-mistake-baseline.js";
import {
  judgeRepeatedMistakes,
  REPEATED_MISTAKE_JUDGING_MS,
  type RepeatedMistakeJudging,
} from "./repeated-mistake-judging.js";
import {
  keepRepeatedMistakeVerdicts,
  readRepeatedMistakeVerdicts,
} from "./repeated-mistake-verdicts.js";
import { sentBackReason } from "./sent-back-reason.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";

/** The window's repeated mistakes from the kept verdicts, after judging the open ones when asked. */
export async function repeatedMistakesOf(
  project: ProjectStorage,
  window: { readonly since: string; readonly until: string },
  openAsk: OpenTurnJudgmentAsk | null,
): Promise<{ repeated: RepeatedMistakes; judging: RepeatedMistakeJudging | null }> {
  const root = project.paths.repositoryRoot;
  const asking = REPEATED_MISTAKE_BASELINE_ASKING;
  const read = async () =>
    readRepeatOutcomes({
      project,
      ...window,
      kept: await readRepeatedMistakeVerdicts(root, asking),
      reasonOf: (correction) => sentBackReason(correction),
    });
  const measured = ({ outcomes }: Awaited<ReturnType<typeof read>>) =>
    measureRepeatedMistakes(countRepeatOutcomes(outcomes));
  const before = await read();
  if (openAsk === null || before.open.length === 0)
    return { repeated: measured(before), judging: null };
  const judging = await judgeRepeatedMistakes(
    before.open,
    await openAsk(asking.judge.provider, performance.now() + REPEATED_MISTAKE_JUDGING_MS, "strong"),
    {
      keep: (verdicts) => keepRepeatedMistakeVerdicts(root, verdicts, new Date()),
      now: () => new Date(),
    },
  );
  return { repeated: measured(await read()), judging };
}
