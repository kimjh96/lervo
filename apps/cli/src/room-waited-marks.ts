// How a waited batch words what its anchors are now (Lervo ADE rooms, "Turns that waited, and
// anchors that moved"): a line per anchor for the batch's current state, and a mark on each
// message whose anchor moved, closed, or could not be checked. The words say only what the check
// saw: a commit a message named is never called the head it was.
import type { AnchorState, UnverifiedReason } from "@lervo/repository-knowledge";

const short = (sha: string): string => sha.slice(0, 9);

/** What an anchor is called in a line. */
export function anchorName(state: AnchorState): string {
  const { anchor } = state;
  switch (anchor.kind) {
    case "pull_request":
      return `PR #${anchor.number}`;
    case "plan_item":
      return anchor.itemId;
    case "tag":
      return anchor.name;
    case "file":
      return anchor.path;
  }
}

const UNVERIFIED: Record<UnverifiedReason, string> = {
  timeout: "the check did not finish in time",
  forge_unreachable: "GitHub did not answer",
  forge_unavailable: "Lervo cannot reach GitHub here",
  ambiguous: "its prefix matches more than one plan item",
  not_found: "nothing by that name was found",
  over_limit: "the batch names more anchors than one check reads",
  unreadable: "Lervo could not read it",
};

/** Why an anchor was not checked, as a sentence. */
export function uncheckedLine(state: AnchorState & { verdict: "unverified" }): string {
  return `${anchorName(state)} was not checked: ${UNVERIFIED[state.reason]}.`;
}

/** The current state of one checked anchor, or null for one that was not checked. */
export function stateLine(state: AnchorState): string | null {
  if (state.verdict === "unverified") return null;
  const name = anchorName(state);
  const now = state.now;
  switch (now.kind) {
    case "pull_request": {
      const pull = now.pullRequest;
      if (pull.state === "open") return `${name}: open, head ${short(pull.head)}.`;
      if (pull.state === "merged")
        return `${name}: merged at ${short(pull.head)}${
          pull.mergeCommit === undefined ? "" : `, merge commit ${short(pull.mergeCommit)}`
        }.`;
      return `${name}: closed without merging.`;
    }
    case "plan_item":
      return now.state === "superseded" && now.supersededBy !== undefined
        ? `${name}: replaced by ${now.supersededBy}.`
        : `${name}: ${now.state.replace("_", " ")}.`;
    case "tag":
      return now.commit === null ? `${name}: deleted.` : `${name}: at ${short(now.commit)}.`;
    case "file":
      return now.sha256 === null ? `${name}: gone.` : `${name}: content changed.`;
  }
}

/** The mark a message gets for one anchor it names, or null when the anchor is current. */
export function anchorMark(state: AnchorState): string | null {
  if (state.verdict === "current") return null;
  if (state.verdict === "unverified") return uncheckedLine(state);
  const { anchor, now } = state;
  if (anchor.kind === "pull_request" && now.kind === "pull_request") {
    const pull = now.pullRequest;
    const name = anchorName(state);
    if (anchor.commit === undefined || pull.head.startsWith(anchor.commit))
      return pull.state === "merged" ? `${name} is merged.` : `${name} is closed.`;
    const gone = pull.commitOnBranch === false ? " and is no longer on its branch" : "";
    const where = pull.state === "open" ? "" : ` (${name} is ${pull.state})`;
    return `names commit ${short(anchor.commit)}, which is not the head of ${name}${gone}${where}.`;
  }
  return stateLine(state);
}
