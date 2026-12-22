// ADR-0549: the Lervo commits a learned notice covers, read from Git alone, so every host that
// pulls the owner host's commits reads the same ones.
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { LERVO_KNOWLEDGE_COMMIT_EMAIL } from "@lervo/repository-knowledge";

const execute = promisify(execFile);
/** Commits itemized per notice; older ones in the range are counted, never revisited. */
const MAXIMUM_COMMITS = 500;
const FIRST_RUN_WINDOW = "24 hours ago";
const GENERATED_RULES = "docs/instructions/generated/";

export async function git(root: string, args: string[], maxBuffer = 1024 * 1024): Promise<string> {
  // Unquoted paths keep non-ASCII names, such as Korean document titles, classifiable.
  const { stdout } = await execute("git", ["-C", root, "-c", "core.quotePath=false", ...args], {
    timeout: 10_000,
    maxBuffer,
  });
  return stdout;
}

/** Issue #830: the rule IDs an owner rule's classifier listed as replaced that the rule kept. */
function heldRuleIds(trailer: string): string[] {
  return trailer
    .split("\x1d")
    .map((ruleId) => ruleId.trim())
    .filter((ruleId) => /^rule_[a-f0-9]{24}$/u.test(ruleId));
}

export interface LervoCommit {
  commit: string;
  subject: string;
  changes: { deleted: boolean; path: string }[];
  ruleDeletions: string[];
  kept: string[];
  trailers: {
    candidate: string;
    reason: string;
    crossCheck: string;
    effect: string;
    effectReason: string;
    effectCrossCheck: string;
  };
}

/** Lervo's commits after the cursor, newest first and bounded, or null when Git cannot say. */
export async function readLervoCommits(input: {
  root: string;
  shownThrough: string | null;
}): Promise<{ head: string; omittedCommits: number; commits: LervoCommit[] } | null> {
  // A cursor that is not an ancestor of HEAD (rewritten or switched history) restarts from the
  // first-run window instead of reporting another branch's commits.
  const reachable =
    input.shownThrough !== null &&
    (await git(input.root, ["merge-base", "--is-ancestor", input.shownThrough, "HEAD"]).then(
      () => true,
      () => false,
    ));
  let log: string;
  let head: string;
  let omittedCommits: number;
  try {
    // The notice covers the whole range up to this HEAD, and the cursor then moves to HEAD. A
    // single-commit cursor inside merged histories could otherwise revisit a parallel branch.
    head = (await git(input.root, ["rev-parse", "HEAD"])).trim();
    const range = reachable
      ? [`${input.shownThrough}..${head}`]
      : ["--since", FIRST_RUN_WINDOW, head];
    const all = (
      await git(
        input.root,
        ["rev-list", `--author=${LERVO_KNOWLEDGE_COMMIT_EMAIL}`, ...range],
        16 * 1024 * 1024,
      )
    )
      .split("\n")
      .filter((commit) => /^[a-f0-9]{40,64}$/u.test(commit));
    // rev-list lists newest first; the newest commits are itemized and the rest are counted.
    const batch = all.slice(0, MAXIMUM_COMMITS);
    omittedCommits = all.length - batch.length;
    if (batch.length === 0) return { head, omittedCommits, commits: [] };
    log = await git(
      input.root,
      [
        "log",
        "--no-walk=unsorted",
        "--format=%x1e%H%x1f%s%x1f%(trailers:key=Lervo-Freshness-Candidate,valueonly,separator=%x1d)%x1f%(trailers:key=Lervo-Freshness-Reason,valueonly,separator=%x1d)%x1f%(trailers:key=Lervo-Freshness-Cross-Check,valueonly,separator=%x1d)%x1f%(trailers:key=Lervo-Effect,valueonly,separator=%x1d)%x1f%(trailers:key=Lervo-Effect-Reason,valueonly,separator=%x1d)%x1f%(trailers:key=Lervo-Effect-Cross-Check,valueonly,separator=%x1d)%x1f%(trailers:key=Lervo-Held-Replacement,valueonly,separator=%x1d)",
        "--name-status",
        "--no-renames",
        ...batch,
      ],
      16 * 1024 * 1024,
    );
  } catch {
    return null;
  }
  const commits: LervoCommit[] = log
    .split("\x1e")
    .filter((block) => block.trim().length > 0)
    .map((block) => {
      const [header = "", ...lines] = block.split("\n");
      const [
        commit = "",
        subject = "",
        candidate = "",
        reason = "",
        crossCheck = "",
        effect = "",
        effectReason = "",
        effectCrossCheck = "",
        heldReplacements = "",
      ] = header.split("\x1f");
      const changes = lines
        .map((line) => /^([A-Z])[0-9]*\t(.+)$/u.exec(line))
        .filter((match) => match !== null)
        .map((match) => ({ deleted: match[1] === "D", path: match[2]! }));
      const ruleDeletions = changes
        .filter((change) => change.deleted && change.path.startsWith(GENERATED_RULES))
        .map((change) => change.path);
      const trailers = {
        candidate: candidate.trim(),
        reason: reason.trim(),
        crossCheck: crossCheck.trim(),
        effect: effect.trim(),
        effectReason: effectReason.trim(),
        effectCrossCheck: effectCrossCheck.trim(),
      };
      const kept = heldRuleIds(heldReplacements);
      return { commit, subject, changes, ruleDeletions, kept, trailers };
    });
  return { head, omittedCommits, commits };
}
