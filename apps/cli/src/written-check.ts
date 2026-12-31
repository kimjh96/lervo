// ADR-0968: judges what a checkout's new commits wrote against the owner rules that cover their
// files. It starts after a hook has answered, looks at HEAD alone, and calls a model only when HEAD
// moved over a commit made there, so no tool call pays for it. Its reads run in the hook's slot;
// its judgment is parked. What it confirms goes to the checkout's record, from which a later tool
// call is denied once (`written-send-back-delivery.ts`).
import { messageText, type MessageId } from "@lervo/message-catalog";
import type { WrittenFile } from "@lervo/repository-knowledge";
import {
  claimWrittenCommits,
  finishWrittenCommit,
  firstWrittenRecord,
  judgeWrittenFiles,
  noteWrittenCheckout,
  readWrittenRecord,
  SEND_BACK_LOCK_WAIT_MS,
  updateWrittenRecord,
  withNewCommits,
  withUnlistedCommits,
  writtenCommitsWait,
  type WrittenCommit,
  type WrittenJudgment,
  type WrittenRule,
} from "@lervo/repository-knowledge-runtime";

import { codedFailureMessage } from "./terminal-coded-message.js";
import { NoEnclosingRepositoryError } from "./terminal-repository-root.js";
import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { parkedTurnJudgment } from "./turn-judgment-parking.js";
import { reviewWrittenAnswers, writtenAnswerPorts } from "./written-answer-check.js";
import {
  WRITTEN_CLAIM_EXPIRES_MS,
  WRITTEN_CLAIM_LOCK_WAIT_MS,
  writtenCheckAsk,
  type WrittenAskPorts,
  type WrittenCheckInput,
} from "./written-check-ask.js";
import { writtenTextRules } from "./written-check-rules.js";
import { checkedOutHead } from "./written-checkout.js";
import { commitsMadeSince, writtenFilesOf, type NewCommit } from "./written-commit-files.js";
import { firstReachedAt } from "./terminal-turn-reached-checkouts.js";

/** How long Git may take to say what the claimed commits wrote; the hook's slot waits for it. */
const GIT_READS_MS = 5_000;

export interface WrittenCheckPorts extends WrittenAskPorts {
  head(root: string): Promise<string | null>;
  /** When a session first reached a checkout no check has looked at; null when nothing says. */
  reached(input: WrittenCheckInput): Promise<Date | null>;
  commits(root: string, since: Date, deadlineAt: number): Promise<NewCommit[]>;
  files(root: string, commit: NewCommit, deadlineAt: number): Promise<WrittenFile[]>;
  rules: typeof writtenTextRules;
}

/** What one check did. */
export type WrittenCheckResult =
  /** HEAD could not be read, so whether it moved is not known; the next check looks again. */
  | "head_unknown"
  /**
   * Git could not say which commits are new. The record says so and the next check looks again; a
   * checkout without a record gets none, so the next look at it is again its first.
   */
  | "commits_unknown"
  /** The checkout was seen for the first time, and no commit was made there since a session reached it. */
  | "first_look"
  /** No commit waits. */
  | "nothing_new"
  /** The claimed commits were judged, or recorded as not read. */
  | "finished";

/** What is judged of one claimed commit; null when it could not be read. */
interface CommitText {
  claim: WrittenCommit;
  files: WrittenFile[] | null;
}

async function textsOf(
  input: WrittenCheckInput,
  ports: WrittenCheckPorts,
  claimed: readonly WrittenCommit[],
): Promise<{ texts: CommitText[]; rules: WrittenRule[] | null }> {
  const deadlineAt = ports.clock() + GIT_READS_MS;
  const texts = await Promise.all(
    claimed.map(async (claim): Promise<CommitText> => {
      const files = await ports.files(input.executionRoot, claim, deadlineAt).catch(() => null);
      const only = claim.only === undefined ? null : new Set(claim.only);
      return { claim, files: files?.filter(({ path }) => only?.has(path) ?? true) ?? null };
    }),
  );
  const paths = [...new Set(texts.flatMap(({ files }) => files?.map(({ path }) => path) ?? []))];
  const rules = paths.length === 0 ? [] : await ports.rules({ ...input, paths }).catch(() => null);
  return { texts, rules };
}

const NOTHING_TO_JUDGE: WrittenJudgment = {
  breaks: [],
  failed: [],
  tooLong: [],
  cleared: 0,
  undecided: 0,
};

/** Judges each claimed commit and records it as soon as it is judged. */
async function judgeClaims(
  input: WrittenCheckInput,
  ports: WrittenCheckPorts,
  claimed: readonly WrittenCommit[],
): Promise<void> {
  const { texts, rules } = await textsOf(input, ports, claimed);
  const covers = (files: readonly WrittenFile[]) =>
    files.some(({ path }) => rules?.some(({ paths }) => paths.has(path)));
  const ask = texts.some(({ files }) => files !== null && covers(files))
    ? writtenCheckAsk(input, ports)
    : null;
  await Promise.all(
    texts.map(async ({ claim, files }) => {
      let judgment: WrittenJudgment | null = null;
      if (files !== null && rules !== null)
        judgment =
          ask === null || !covers(files)
            ? NOTHING_TO_JUDGE
            : await judgeWrittenFiles({ files, rules, ask }).catch(() => null);
      const note = async () => {
        if (input.passing === true || judgment === null || judgment.breaks.length === 0) return;
        await noteWrittenCheckout(input.evidenceRoot, input, input.executionRoot, {
          waitMs: SEND_BACK_LOCK_WAIT_MS,
        });
      };
      // Before, so a list that cannot be written leaves the commit to the next check; and after, since
      // a turn's end that saw no break yet may have forgotten the checkout meanwhile.
      await note();
      await updateWrittenRecord(
        input.evidenceRoot,
        input.executionRoot,
        (current) => ({
          record: current && finishWrittenCommit(current, claim, judgment, ports.now()),
          result: undefined,
        }),
        { waitMs: SEND_BACK_LOCK_WAIT_MS },
      );
      await note();
    }),
  );
}

/**
 * Looks at the checkout's HEAD, and judges the commits made there since the last look. It throws when
 * the record, or at a first look a session's notes, cannot be read, or the record stays locked; the
 * next check then looks again from the same place.
 */
export async function checkWrittenCommits(
  input: WrittenCheckInput,
  ports: WrittenCheckPorts,
): Promise<WrittenCheckResult> {
  const { evidenceRoot, executionRoot } = input;
  // Taken before HEAD is read, so a commit made meanwhile falls after this look.
  const lookedAt = ports.now();
  const head = await ports.head(executionRoot);
  if (head === null) return "head_unknown";
  const record = await readWrittenRecord(evidenceRoot, executionRoot);
  if (record?.head === head && !writtenCommitsWait(record, lookedAt, WRITTEN_CLAIM_EXPIRES_MS))
    return "nothing_new";
  // A command can commit in a checkout before any call runs there. What was made since any
  // session reached it is new, whichever looks first; what it held before is not. Notes that cannot be read end this check, so the
  // checkout stays one no check has looked at, and what was made there stays in the report's count.
  const since =
    record === null
      ? await ports.reached(input)
      : record.head === head
        ? null
        : new Date(record.lookedAt);
  const made =
    since === null
      ? []
      : await ports.commits(executionRoot, since, ports.clock() + GIT_READS_MS).catch(() => null);
  if (made === null) {
    await updateWrittenRecord(
      evidenceRoot,
      executionRoot,
      (current) => ({ record: current && withUnlistedCommits(current, lookedAt), result: null }),
      { waitMs: WRITTEN_CLAIM_LOCK_WAIT_MS },
    );
    return "commits_unknown";
  }
  const claimed = await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      const looked =
        current === null
          ? firstWrittenRecord(executionRoot, head, lookedAt, made)
          : withNewCommits(current, head, made, lookedAt);
      const next = claimWrittenCommits(looked, ports.now(), WRITTEN_CLAIM_EXPIRES_MS);
      const first = current === null && made.length === 0;
      return { record: next.record, result: first ? null : next.claimed };
    },
    { waitMs: WRITTEN_CLAIM_LOCK_WAIT_MS },
  );
  if (claimed === null) return "first_look";
  if (claimed.length === 0) return "nothing_new";
  await judgeClaims(input, ports, claimed);
  return "finished";
}

const checkoutPorts = {
  head: checkedOutHead,
  reached: ({ evidenceRoot, executionRoot }: WrittenCheckInput) =>
    firstReachedAt(evidenceRoot, executionRoot),
  commits: commitsMadeSince,
  files: writtenFilesOf,
  rules: writtenTextRules,
  now: () => new Date(),
  clock: () => performance.now(),
};

/** How a check that could not go on is said: its fixed code, and the words after it. */
const STOPPED = {
  commits: { code: "written_commits_unchecked", words: "writtenCheck.commitsStopped" },
  answers: { code: "written_answers_unreviewed", words: "writtenCheck.answersStopped" },
} as const satisfies Record<string, { code: string; words: MessageId }>;

/**
 * Starts the checks of the checkout `roots` names, for a hook already answered, without waiting for
 * them: of its new commits, and of what agents answered for earlier breaks (ADR-1020). Their reads
 * drain with the hook's slot; from its first provider call each is parked as `written_check`. The
 * result is the commit check's. Never rejects: a check that could not go on is told to `tell`, the
 * hook's error output. A directory of no project has nothing to check.
 */
export async function startWrittenCheck(
  roots: Promise<{ evidenceRoot: string; executionRoot: string }>,
  session: Pick<WrittenCheckInput, "provider" | "providerSessionId" | "passing">,
  openAsk: OpenTurnJudgmentAsk,
  tell: (line: string) => void,
): Promise<WrittenCheckResult | "failed"> {
  const parkedCheck = <Result>(
    { code, words }: (typeof STOPPED)[keyof typeof STOPPED],
    check: (input: WrittenCheckInput, parked: OpenTurnJudgmentAsk) => Promise<Result>,
  ) =>
    parkedTurnJudgment(
      openAsk,
      async (parked) => {
        try {
          const { evidenceRoot, executionRoot } = await roots;
          return await check({ ...session, evidenceRoot, executionRoot }, parked);
        } catch (error) {
          if (!(error instanceof NoEnclosingRepositoryError))
            tell(codedFailureMessage(code, [], messageText(words), error));
          return "failed" as const;
        }
      },
      "written_check",
    );
  const [checked] = await Promise.all([
    parkedCheck(STOPPED.commits, (input, parked) =>
      checkWrittenCommits(input, { ...checkoutPorts, openAsk: parked }),
    ),
    parkedCheck(STOPPED.answers, (input, parked) =>
      reviewWrittenAnswers(input, { ...writtenAnswerPorts, openAsk: parked }),
    ),
  ]);
  return checked;
}
