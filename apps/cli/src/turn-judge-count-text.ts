// How the day report prints what the turn judge answered for one subject, whichever its source.
import type { OwnerRuleTurnJudgeCounts } from "@lervo/repository-knowledge-runtime";

export const turnJudgeCountText = (count: OwnerRuleTurnJudgeCounts): string =>
  `given ${count.given} · kept ${count.kept} · violated ${count.violated} · cleared ${count.cleared} · not judgeable ${count.not_judgeable} · unchecked ${count.unchecked}`;
