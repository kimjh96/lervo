// ADR-0968: what the check of the agents' commits found, as `lervo knowledge rules violations` shows
// it: each break of an owner rule in the text a commit wrote and what became of it, with what was
// not read or not decided counted beside it instead of passed.
import {
  writtenBreakState,
  type WrittenBreak,
  type WrittenBreakState,
  type WrittenRecordRead,
} from "@lervo/repository-knowledge-runtime";

import type { UnjudgedCommits } from "./written-unjudged-commits.js";

export interface WrittenBreakSummary {
  /** Checkouts whose record changed in the period. */
  checkouts: number;
  /** Records that could not be read; their commits and breaks are unknown, not zero. */
  unreadable: number;
  /** Checkouts whose new commits Git could not list since some look; how many is unknown. */
  unlisted: number;
  /** Checkouts where the work records of postponed breaks could not be read at the last look. */
  postponedUnread: number;
  commits: {
    judged: number;
    /** Not judged yet, or being judged. */
    waiting: number;
    /** Commits of which nothing could be read. */
    unread: number;
  };
  /** Commits no check looked at; null when Git could not say which checkouts there are. */
  unjudged: UnjudgedCommits | null;
  /** Files no judgment read whole, in commits that were judged. */
  uncheckedFiles: number;
  /** Places the judge named that the independent check cleared, or could not decide. */
  cleared: number;
  undecided: number;
  /** What the bounds of records dropped since they began; it is in no other count here. */
  dropped: { commits: number; breaks: number; untold: number; open: number };
  /** Told breaks of the period that no answer has named, only counted (ADR-1041). */
  leftOut: number;
  /** Breaks of the period whose answer a review found wrong at least once. */
  upheld: number;
  states: Record<WrittenBreakState, number>;
  /** How many of each state were told only as a number: no answer has shown the agent the line. */
  leftOutStates: Record<WrittenBreakState, number>;
  breaks: {
    at: string;
    ruleId: string;
    path: string;
    commit: string;
    quote: string;
    state: WrittenBreakState;
    /** Told only as a number (ADR-1041). */
    leftOut: boolean;
    /** What the agent said of it, and the record that holds one left for later. */
    answer?: { kind: string; words?: string; item?: string };
    /** Why a review decided as it did, its last finding that the place breaks the rule included. */
    review?: string;
  }[];
}

/** What was said of a break and what a review made of it, for one that has either. */
function saidOf({
  answer,
  review,
  upheld,
}: WrittenBreak): Pick<WrittenBreakSummary["breaks"][number], "answer" | "review"> {
  const said = answer ?? upheld;
  const decided = review?.reason ?? upheld?.reason;
  return {
    ...(said === undefined
      ? {}
      : {
          answer: {
            kind: said.kind,
            ...(said.words === undefined ? {} : { words: said.words }),
            ...(answer?.item === undefined ? {} : { item: answer.item }),
          },
        }),
    ...(decided === undefined ? {} : { review: decided }),
  };
}

const noneOfAnyState = (): Record<WrittenBreakState, number> => ({
  undelivered: 0,
  rule_ended: 0,
  gone_before_delivery: 0,
  corrected_in_turn: 0,
  corrected_later: 0,
  delivered: 0,
  unseen: 0,
  unanswered: 0,
  postponed: 0,
  disputed: 0,
  cleared: 0,
  undecided: 0,
  reopened: 0,
});

export function writtenBreakSummary(
  read: WrittenRecordRead,
  since: Date,
  unjudged: UnjudgedCommits | null,
): WrittenBreakSummary {
  const inPeriod = (at: string) => Date.parse(at) >= since.getTime();
  const commits = read.records.flatMap((record) =>
    record.commits.filter(({ seenAt }) => inPeriod(seenAt)),
  );
  const done = commits.filter(({ state }) => state === "done");
  const sum = (count: (commit: (typeof commits)[number]) => number) =>
    commits.reduce((total, commit) => total + count(commit), 0);
  const states = noneOfAnyState();
  const leftOutStates = noneOfAnyState();
  const found = read.records.flatMap((record) =>
    record.breaks.filter(({ foundAt }) => inPeriod(foundAt)),
  );
  const breaks = found
    .map((item) => {
      const state = writtenBreakState(item);
      const leftOut = item.leftOut === true;
      states[state] += 1;
      if (leftOut) leftOutStates[state] += 1;
      const { foundAt: at, ruleId, path, commit, quote } = item;
      return { at, ruleId, path, commit, quote, state, leftOut, ...saidOf(item) };
    })
    .sort((left, right) => (left.at < right.at ? -1 : left.at > right.at ? 1 : 0));
  const dropped = read.records.flatMap((record) =>
    record.dropped !== undefined && inPeriod(record.dropped.newestAt) ? [record.dropped] : [],
  );
  const lost = (count: (of: (typeof dropped)[number]) => number) =>
    dropped.reduce((total, of) => total + count(of), 0);
  return {
    checkouts: read.records.length,
    unreadable: read.unreadable,
    unlisted: read.records.filter(({ unlistedSince }) => unlistedSince !== undefined).length,
    postponedUnread: read.records.filter(
      ({ postponedUnreadSince }) => postponedUnreadSince !== undefined,
    ).length,
    commits: {
      judged: done.filter(({ unread }) => !unread).length,
      waiting: commits.length - done.length,
      unread: done.filter(({ unread }) => unread).length,
    },
    unjudged,
    uncheckedFiles: sum(({ unchecked }) => unchecked.files),
    cleared: sum(({ cleared }) => cleared),
    undecided: sum(({ undecided }) => undecided),
    dropped: {
      commits: lost((of) => of.commits),
      breaks: lost((of) => of.breaks),
      untold: lost((of) => of.untold),
      open: lost((of) => of.open ?? 0),
    },
    leftOut: breaks.filter(({ leftOut }) => leftOut).length,
    upheld: found.filter(({ upheld }) => upheld !== undefined).length,
    states,
    leftOutStates,
    breaks,
  };
}

const STATE_TEXT: Record<WrittenBreakState, string> = {
  undelivered: "not told yet: no tool call where its commit was made since",
  rule_ended: "not told: its rule has ended",
  gone_before_delivery: "corrected before it was told",
  delivered: "told, its turn has not ended",
  corrected_in_turn: "corrected in the turn it was told",
  corrected_later: "corrected later",
  unseen: "told, and the turn's end could not read the line in the checkout or on its branch",
  unanswered: "told, still standing, and nothing said of it",
  postponed: "left for later under an open work record",
  disputed: "answered and waiting for its review",
  cleared: "reviewed: breaks nothing",
  undecided: "answered, and the review could not decide",
  reopened: "to be told once more",
};

/** Said beside what became of a break whose line no answer has shown the agent. */
const ONLY_COUNTED = "told only as a number";

/** The report's code for checkouts Git could not list. */
const CHECKOUTS_UNLISTED = "written_checkouts_unlisted";

/** What the report says around the counts; one place for its words. */
const REPORT_TEXT = {
  perCheckout:
    "Breaks in committed text are kept per checkout, not per agent; run without --agent to see them.",
  found: ({ breaks, commits, checkouts, states, leftOutStates }: WrittenBreakSummary) =>
    `Breaks in committed text (ADR-0968): ${breaks.length} in ${commits.judged} judged commits of ${checkouts} checkouts: ${(
      Object.keys(STATE_TEXT) as WrittenBreakState[]
    )
      .map((state) => {
        const counted = leftOutStates[state];
        return `${states[state]} ${STATE_TEXT[state]}${counted === 0 ? "" : ` (${counted} of them ${ONLY_COUNTED})`}`;
      })
      .join("; ")}.`,
  notKnown: ({ commits, uncheckedFiles, undecided, cleared }: WrittenBreakSummary) =>
    `  Not known: ${commits.waiting} commits not judged yet, ${commits.unread} commits not read, ${uncheckedFiles} files not read whole, ${undecided} places not decided. The independent check cleared ${cleared} places.`,
  unjudged: (found: UnjudgedCommits | null) =>
    found === null
      ? `  ${CHECKOUTS_UNLISTED}: Git could not list the repository's checkouts, so how many commits no check looked at is unknown. Run the command again.`
      : `  Not looked at by any check: ${found.commits} commits made in ${found.checkouts} checkouts, whoever made them. ${found.unread} checkouts could not be read, and a removed one is not counted.`,
  upheld: (count: number) => `  Answers a review found wrong: ${count} breaks.`,
  leftOut: (count: number) =>
    `  Told only as a number, because the denied call's answer had no room to name them: ${count} breaks.`,
  unreadable: (count: number) =>
    `  ${count} checkout records could not be read; what they hold is unknown.`,
  unlisted: (count: number) =>
    `  In ${count} checkouts Git could not list the new commits; how many were not judged is unknown.`,
  postponedUnread: (count: number) =>
    `  In ${count} checkouts Lervo could not read the work records that hold postponed breaks; whether those are still open is unknown.`,
  dropped: ({ breaks, untold, open, commits }: WrittenBreakSummary["dropped"]) =>
    `  Not counted above: full records dropped ${breaks} breaks, ${untold} of them never told and ${open} told and still open, and ${commits} judged commits since they began.`,
  answer: (said: string) => ` · answer ${said}`,
  review: (reason: string) => ` · review: ${reason}`,
  item: ({
    at,
    ruleId,
    path,
    commit,
    quote,
    state,
    leftOut,
  }: WrittenBreakSummary["breaks"][number]) =>
    `  ${at} ${ruleId} ${path} (${commit}): "${quote}" (${STATE_TEXT[state]}${leftOut ? `; ${ONLY_COUNTED}` : ""})`,
} as const;

function answerText({ answer, review }: WrittenBreakSummary["breaks"][number]): string {
  const said =
    answer === undefined
      ? ""
      : REPORT_TEXT.answer([answer.kind, answer.item, answer.words].filter(Boolean).join(": "));
  return `${said}${review === undefined ? "" : REPORT_TEXT.review(review)}`;
}

/** The lines of the summary; `null` says the records are kept per checkout, not per agent. */
export function formatWrittenBreakSummary(summary: WrittenBreakSummary | null): string[] {
  if (summary === null) return [REPORT_TEXT.perCheckout];
  const { dropped } = summary;
  const counted = (count: number, words: (count: number) => string) =>
    count > 0 ? [words(count)] : [];
  return [
    REPORT_TEXT.found(summary),
    REPORT_TEXT.notKnown(summary),
    REPORT_TEXT.unjudged(summary.unjudged),
    REPORT_TEXT.upheld(summary.upheld),
    ...counted(summary.leftOut, REPORT_TEXT.leftOut),
    ...counted(summary.unreadable, REPORT_TEXT.unreadable),
    ...counted(summary.unlisted, REPORT_TEXT.unlisted),
    ...counted(summary.postponedUnread, REPORT_TEXT.postponedUnread),
    ...(dropped.breaks + dropped.commits > 0 ? [REPORT_TEXT.dropped(dropped)] : []),
    ...summary.breaks.map((item) => `${REPORT_TEXT.item(item)}${answerText(item)}`),
  ];
}
