// ADR-0968: judges what a checkout's new commits wrote against the owner rules that cover their
// files. It starts after a hook has answered, looks at HEAD alone, and calls a model only when HEAD
// moved over a commit made there, so no tool call pays for it. Its reads run in the hook's slot;
// its judgment is parked. What it confirms goes to the checkout's record, from which a later tool
// call is denied once (`written-send-back-delivery.ts`).
import { boundedConcurrency } from "@lervo/orchestrator";
import { sha256, type WrittenFile } from "@lervo/repository-knowledge";
import {
  claimWrittenCommits,
  finishWrittenCommit,
  firstWrittenRecord,
  judgeWrittenFiles,
  readWrittenRecord,
  recordedJudgmentAsk,
  SEND_BACK_LOCK_WAIT_MS,
  updateWrittenRecord,
  withNewCommits,
  withUnlistedCommits,
  writtenCommitsWait,
  type WrittenCommit,
  type WrittenJudgment,
  type WrittenRule,
} from "@lervo/repository-knowledge-runtime";

import type { OpenTurnJudgmentAsk } from "./turn-judgment-ask.js";
import { parkedTurnJudgment } from "./turn-judgment-parking.js";
import { writtenTextRules } from "./written-check-rules.js";
import { checkedOutBranch, checkedOutHead } from "./written-checkout.js";
import { commitsMadeSince, writtenFilesOf, type NewCommit } from "./written-commit-files.js";

/** How long one check's judgment may take; files it did not reach are tried once more. */
const WRITTEN_CHECK_JUDGMENT_MS = 180_000;
/** When another check takes a claim over: its judgment's time, and what recording it may take. */
const CLAIM_EXPIRES_MS = WRITTEN_CHECK_JUDGMENT_MS + 30_000;
/** How long Git may take to say what the claimed commits wrote; the hook's slot waits for it. */
const GIT_READS_MS = 5_000;
/** How long a check waits to claim; past it the next one claims. */
const CLAIM_LOCK_WAIT_MS = 200;
/** Provider calls of one check running at once. */
const CALLS_AT_ONCE = 3;

export interface WrittenCheckInput {
  evidenceRoot: string;
  executionRoot: string;
  provider: "claude" | "codex";
  providerSessionId: string;
}

export interface WrittenCheckPorts {
  openAsk: OpenTurnJudgmentAsk;
  head(root: string): Promise<string | null>;
  branch(root: string): Promise<string | null>;
  commits(root: string, since: Date, deadlineAt: number): Promise<NewCommit[]>;
  files(root: string, commit: NewCommit, deadlineAt: number): Promise<WrittenFile[]>;
  rules: typeof writtenTextRules;
  now(): Date;
  /** The `performance.now()` clock deadlines are on. */
  clock(): number;
}

/** What one check did. */
export type WrittenCheckResult =
  /** HEAD could not be read, so whether it moved is not known; the next check looks again. */
  | "head_unknown"
  /** Git could not say which commits are new; the record says so, and the next check looks again. */
  | "commits_unknown"
  /** The checkout was seen for the first time, and nothing it held is judged. */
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

/** The ask of one check: opened at its first call, its calls recorded and held to the bound. */
function checkAsk(input: WrittenCheckInput, ports: WrittenCheckPorts) {
  const atOnce = boundedConcurrency(CALLS_AT_ONCE);
  const opened = ports
    .openAsk(input.provider, ports.clock() + WRITTEN_CHECK_JUDGMENT_MS, "balanced")
    .then((bound) =>
      recordedJudgmentAsk({
        root: input.evidenceRoot,
        ask: bound.ask,
        call: {
          source: "written_check",
          ...bound.judge,
          sessionDigest: sha256(input.providerSessionId),
          turnKey: null,
          wordsEnd: null,
        },
        now: ports.now,
      }),
    );
  return async (...call: Parameters<Awaited<typeof opened>>) => {
    const ask = await opened;
    return atOnce(() => ask(...call));
  };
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
  const [branch, { texts, rules }] = await Promise.all([
    ports.branch(input.executionRoot),
    textsOf(input, ports, claimed),
  ]);
  const covers = (files: readonly WrittenFile[]) =>
    files.some(({ path }) => rules?.some(({ paths }) => paths.has(path)));
  const ask = texts.some(({ files }) => files !== null && covers(files))
    ? checkAsk(input, ports)
    : null;
  await Promise.all(
    texts.map(async ({ claim, files }) => {
      let judgment: WrittenJudgment | null = null;
      if (files !== null && rules !== null)
        judgment =
          ask === null || !covers(files)
            ? NOTHING_TO_JUDGE
            : await judgeWrittenFiles({ files, rules, ask }).catch(() => null);
      await updateWrittenRecord(
        input.evidenceRoot,
        input.executionRoot,
        (current) => ({
          record: current && finishWrittenCommit(current, claim, judgment, branch, ports.now()),
          result: undefined,
        }),
        { waitMs: SEND_BACK_LOCK_WAIT_MS },
      );
    }),
  );
}

/**
 * Looks at the checkout's HEAD, and judges the commits made there since the last look. It throws when
 * the record cannot be read or stays locked; the next check then looks again from the same place.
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
  if (record?.head === head && !writtenCommitsWait(record, lookedAt, CLAIM_EXPIRES_MS))
    return "nothing_new";
  const made =
    record === null || record.head === head
      ? []
      : await ports
          .commits(executionRoot, new Date(record.lookedAt), ports.clock() + GIT_READS_MS)
          .catch(() => null);
  if (made === null) {
    await updateWrittenRecord(
      evidenceRoot,
      executionRoot,
      (current) => ({ record: current && withUnlistedCommits(current, lookedAt), result: null }),
      { waitMs: CLAIM_LOCK_WAIT_MS },
    );
    return "commits_unknown";
  }
  const claimed = await updateWrittenRecord(
    evidenceRoot,
    executionRoot,
    (current) => {
      if (current === null)
        return { record: firstWrittenRecord(executionRoot, head, lookedAt), result: null };
      const next = claimWrittenCommits(
        withNewCommits(current, head, made, lookedAt),
        ports.now(),
        CLAIM_EXPIRES_MS,
      );
      return { record: next.record, result: next.claimed };
    },
    { waitMs: CLAIM_LOCK_WAIT_MS },
  );
  if (claimed === null) return "first_look";
  if (claimed.length === 0) return "nothing_new";
  await judgeClaims(input, ports, claimed);
  return "finished";
}

const checkoutPorts = {
  head: checkedOutHead,
  branch: checkedOutBranch,
  commits: commitsMadeSince,
  files: writtenFilesOf,
  rules: writtenTextRules,
  now: () => new Date(),
  clock: () => performance.now(),
};

/**
 * Starts the check of the checkout `roots` names, for a hook already answered, without waiting for
 * it. Its reads drain with the hook's slot; from its first provider call it is parked as
 * `written_check`. Never rejects.
 */
export function startWrittenCheck(
  roots: Promise<{ evidenceRoot: string; executionRoot: string }>,
  session: Pick<WrittenCheckInput, "provider" | "providerSessionId">,
  openAsk: OpenTurnJudgmentAsk,
): Promise<WrittenCheckResult | "failed"> {
  return parkedTurnJudgment(
    openAsk,
    async (parked) => {
      try {
        const { evidenceRoot, executionRoot } = await roots;
        return await checkWrittenCommits(
          { ...session, evidenceRoot, executionRoot },
          { ...checkoutPorts, openAsk: parked },
        );
      } catch {
        return "failed" as const;
      }
    },
    "written_check",
  );
}
