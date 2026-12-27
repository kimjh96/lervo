// ADR-0968: what the check of the agents' commits found, as `lervo knowledge rules violations` shows
// it: each break of an owner rule in the text a commit wrote and what became of it, with what was
// not read or not decided counted beside it instead of passed.
import {
  writtenBreakState,
  type WrittenBreak,
  type WrittenBreakState,
  type WrittenRecordRead,
} from "@lervo/repository-knowledge-runtime";

export interface WrittenBreakSummary {
  /** Checkouts whose record changed in the period. */
  checkouts: number;
  /** Records that could not be read; their commits and breaks are unknown, not zero. */
  unreadable: number;
  /** Checkouts whose new commits Git could not list since some look; how many is unknown. */
  unlisted: number;
  commits: {
    judged: number;
    /** Not judged yet, or being judged. */
    waiting: number;
    /** Commits of which nothing could be read. */
    unread: number;
  };
  /** Files no judgment read whole, in commits that were judged. */
  uncheckedFiles: number;
  /** Places the judge named that the independent check cleared, or could not decide. */
  cleared: number;
  undecided: number;
  /** What the bounds of records dropped since they began; it is in no other count here. */
  dropped: { commits: number; breaks: number; untold: number; open: number };
  /** Breaks of the period whose answer a review found wrong at least once. */
  upheld: number;
  states: Record<WrittenBreakState, number>;
  breaks: {
    at: string;
    ruleId: string;
    path: string;
    commit: string;
    quote: string;
    state: WrittenBreakState;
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

export function writtenBreakSummary(read: WrittenRecordRead, since: Date): WrittenBreakSummary {
  const inPeriod = (at: string) => Date.parse(at) >= since.getTime();
  const commits = read.records.flatMap((record) =>
    record.commits.filter(({ seenAt }) => inPeriod(seenAt)),
  );
  const done = commits.filter(({ state }) => state === "done");
  const sum = (count: (commit: (typeof commits)[number]) => number) =>
    commits.reduce((total, commit) => total + count(commit), 0);
  const states: WrittenBreakSummary["states"] = {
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
  };
  const found = read.records.flatMap((record) =>
    record.breaks.filter(({ foundAt }) => inPeriod(foundAt)),
  );
  const breaks = found
    .map((item) => {
      const state = writtenBreakState(item);
      states[state] += 1;
      const { foundAt: at, ruleId, path, commit, quote } = item;
      return { at, ruleId, path, commit, quote, state, ...saidOf(item) };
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
    commits: {
      judged: done.filter(({ unread }) => !unread).length,
      waiting: commits.length - done.length,
      unread: done.filter(({ unread }) => unread).length,
    },
    uncheckedFiles: sum(({ unchecked }) => unchecked.files),
    cleared: sum(({ cleared }) => cleared),
    undecided: sum(({ undecided }) => undecided),
    dropped: {
      commits: lost((of) => of.commits),
      breaks: lost((of) => of.breaks),
      untold: lost((of) => of.untold),
      open: lost((of) => of.open ?? 0),
    },
    upheld: found.filter(({ upheld }) => upheld !== undefined).length,
    states,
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
  unseen: "told, and the turn's end could not look at the file",
  unanswered: "told, still standing, and nothing said of it",
  postponed: "left for later under an open work record",
  disputed: "answered and waiting for its review",
  cleared: "reviewed: breaks nothing",
  undecided: "answered, and the review could not decide",
  reopened: "to be told once more",
};

function answerText({ answer, review }: WrittenBreakSummary["breaks"][number]): string {
  const said =
    answer === undefined
      ? ""
      : ` · answer ${[answer.kind, answer.item, answer.words].filter(Boolean).join(": ")}`;
  return `${said}${review === undefined ? "" : ` · review: ${review}`}`;
}

/** The lines of the summary; `null` says the records are kept per checkout, not per agent. */
export function formatWrittenBreakSummary(summary: WrittenBreakSummary | null): string[] {
  if (summary === null)
    return [
      "Breaks in committed text are kept per checkout, not per agent; run without --agent to see them.",
    ];
  const { commits, states, breaks } = summary;
  const counts = (Object.keys(STATE_TEXT) as WrittenBreakState[]).map(
    (state) => `${states[state]} ${STATE_TEXT[state]}`,
  );
  const lines = [
    `Breaks in committed text (ADR-0968): ${breaks.length} in ${commits.judged} judged commits of ${summary.checkouts} checkouts: ${counts.join("; ")}.`,
    `  Not known: ${commits.waiting} commits not judged yet, ${commits.unread} commits not read, ${summary.uncheckedFiles} files not read whole, ${summary.undecided} places not decided. The independent check cleared ${summary.cleared} places.`,
    `  Answers a review found wrong: ${summary.upheld} breaks.`,
  ];
  if (summary.unreadable > 0)
    lines.push(
      `  ${summary.unreadable} checkout records could not be read; what they hold is unknown.`,
    );
  if (summary.unlisted > 0)
    lines.push(
      `  In ${summary.unlisted} checkouts Git could not list the new commits; how many were not judged is unknown.`,
    );
  const { dropped } = summary;
  if (dropped.breaks + dropped.commits > 0)
    lines.push(
      `  Not counted above: full records dropped ${dropped.breaks} breaks, ${dropped.untold} of them never told and ${dropped.open} told and still open, and ${dropped.commits} judged commits since they began.`,
    );
  for (const item of breaks)
    lines.push(
      `  ${item.at} ${item.ruleId} ${item.path} (${item.commit}): "${item.quote}" (${STATE_TEXT[item.state]})${answerText(item)}`,
    );
  return lines;
}
