// ADR-0889: the reason `lervo work done --problem` gives is also its author's lesson, on the files
// it is about, so the next edit there brings it. The call that sends the work back carries the
// reason once; the lesson is what later sessions on the same files are given.
import type { ProjectStorage } from "@lervo/project-storage";
import {
  sentBackPaths,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { problemReasonOf } from "./work-command-arguments.js";
import { DEFAULT_TRACKING_REF } from "./work-default-branch.js";
import { commitFiles, lessonPaths } from "./work-learned-paths.js";
import { keepWorkMemory } from "./work-memory.js";
import { runGit } from "./workspace-base-git.js";

const CHANGE_READ_MS = 5_000;

interface SentBack {
  readonly storage: ProjectStorage;
  readonly roots: { readonly evidenceRoot: string; readonly executionRoot: string };
  readonly ledger: Pick<WorkLedger, "records">;
  /** The review's record, with the verdict just written. */
  readonly review: WorkRecord;
  readonly reviewer: WorkAgent;
  /** The commit the command named, if any. */
  readonly commit: string | null;
  readonly now: Date;
}

/** Whose work the review sends back: the reviewed record's worker, else who asked for the review. */
function authorOf({ ledger, review, reviewer }: SentBack): WorkAgent | null {
  const reviewed = review.reviews === null ? undefined : ledger.records.get(review.reviews);
  const author = reviewed?.worker ?? review.requester;
  return author.kind === "agent" && author.agentId !== reviewer.agentId ? author : null;
}

/** The commit the verdict judged: the one named, the verdict's own, else the reviewed result's. */
function judgedCommit({ ledger, review, commit }: SentBack): string | null {
  const reviewed = review.reviews === null ? undefined : ledger.records.get(review.reviews);
  return commit ?? review.verdicts.at(-1)?.commit ?? reviewed?.result?.commit ?? null;
}

/**
 * The files of the whole change the commit ends, since a review judges a branch and not its last
 * commit; the commit's own when the default branch already holds it or cannot be compared.
 */
async function changedFiles(root: string, commit: string): Promise<string[]> {
  const range = `${DEFAULT_TRACKING_REF}...${commit}`;
  const listed = await runGit(root, ["diff", "--name-only", "-z", range], {
    timeout: CHANGE_READ_MS,
    raw: true,
  }).catch(() => "");
  const files = listed.split("\0").filter((path) => path !== "");
  return files.length > 0 ? files : commitFiles(root, commit);
}

/**
 * Keeps the reason as the author's lesson. Returns the line that tells the reviewer what was not
 * kept, or an empty one; the verdict stands either way.
 */
export async function keepSentBackLesson(problem: string, sentBack: SentBack): Promise<string> {
  const author = authorOf(sentBack);
  if (author === null) return "";
  const reason = problemReasonOf(problem);
  const commit = judgedCommit(sentBack);
  const root = sentBack.roots.executionRoot;
  const changed = commit === null ? [] : await changedFiles(root, commit);
  const missed = await keepWorkMemory({
    storage: sentBack.storage,
    repositoryRoot: root,
    change: {
      kind: "sent_back",
      author: { agentId: author.agentId, workspaceId: author.workspaceId },
      review: { itemId: sentBack.review.itemId, commit, reason },
      paths: lessonPaths(sentBackPaths(reason, changed)),
    },
    now: sentBack.now,
  });
  if (missed !== null)
    return `The verdict was written, but its reason was not kept as ${author.agentId}'s lesson (${missed}).`;
  return changed.length > 0
    ? ""
    : `The reason was kept as ${author.agentId}'s lesson, but on no files: ${commit === null ? "the review names no commit" : `Git gave no files for ${commit}`}. No later edit will bring it.`;
}
