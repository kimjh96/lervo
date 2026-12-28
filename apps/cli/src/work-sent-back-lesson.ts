// The reason work was sent back for is also its author's lesson, on the files it is about, so the
// next edit there brings it: a review's `--problem` (ADR-0885), and the `--reason` a result is
// returned with (ADR-0895). The call that sends the work back carries the reason once; the lesson is
// what later sessions on the same files are given.
import { messageText } from "@lervo/message-catalog";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  AGENT_MEMORY_FILE_LIMIT,
  sentBackPaths,
  type SentBackWork,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { DEFAULT_TRACKING_REF } from "./work-default-branch.js";
import { commitFiles } from "./work-learned-paths.js";
import { keepWorkMemory } from "./work-memory.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

const FILES_READ_MS = 5_000;

/** Whose work goes back, and what was judged. */
export interface SentBack {
  readonly author: WorkAgent;
  readonly work: SentBackWork;
}

/**
 * What a review's problem sends back: the reviewed record's worker, else who asked for the review,
 * is the author, and the commit is the one named, the verdict's own, else the reviewed result's.
 * Null when no other agent made the work.
 */
export function problemSentBack(
  ledger: Pick<WorkLedger, "records">,
  review: WorkRecord,
  said: { readonly by: WorkAgent; readonly commit: string | null; readonly reason: string },
): SentBack | null {
  const reviewed = review.reviews === null ? undefined : ledger.records.get(review.reviews);
  const author = reviewed?.worker ?? review.requester;
  if (author.kind !== "agent" || author.agentId === said.by.agentId) return null;
  const commit = said.commit ?? review.verdicts.at(-1)?.commit ?? reviewed?.result?.commit ?? null;
  return {
    author,
    work: { itemId: review.itemId, reviewed: review.reviews, commit, reason: said.reason },
  };
}

/** What a return sends back: the record as it stood before, whose result the return clears. */
export function returnSentBack(
  before: WorkRecord,
  said: { readonly by: WorkAgent; readonly reason: string },
): SentBack | null {
  const { worker, itemId, result } = before;
  if (worker.kind !== "agent" || worker.agentId === said.by.agentId) return null;
  const commit = result?.commit ?? null;
  return { author: worker, work: { itemId, reviewed: null, commit, reason: said.reason } };
}

interface Files {
  readonly files: readonly string[];
  /** What Git could not tell, in words for the sender. */
  readonly unread: string | null;
}

/** Git's failure in a few words: its exit code, or that it was stopped or never started. */
function gitFailure(error: unknown): string {
  if (!(error instanceof GitRunError)) throw error;
  return error.code === null ? error.stderr.trim() : `git exit ${error.code}`;
}

async function listFiles(root: string, arguments_: readonly string[]): Promise<string[]> {
  const listed = await runGit(root, arguments_, { timeout: FILES_READ_MS, raw: true });
  return listed.split("\0").filter((path) => path !== "");
}

/**
 * The files of the whole change the commit ends, since a review judges a branch and not its last
 * commit; the commit's own when the default branch already holds it or cannot be compared.
 */
async function changedFiles(root: string, commit: string): Promise<Files> {
  const range = `${DEFAULT_TRACKING_REF}...${commit}`;
  try {
    const files = await listFiles(root, ["diff", "--name-only", "-z", range]);
    return { files: files.length > 0 ? files : await commitFiles(root, commit), unread: null };
  } catch (error) {
    const unread = `the change could not be compared with ${DEFAULT_TRACKING_REF} (${gitFailure(error)}), so only the files of ${commit} count as changed`;
    return { files: await commitFiles(root, commit), unread };
  }
}

/** Every file of the repository at a commit, for a file the reason names beside the change. */
async function repositoryFiles(root: string, commit: string): Promise<Files> {
  try {
    const files = await listFiles(root, ["ls-tree", "-r", "--name-only", "-z", commit]);
    return { files, unread: null };
  } catch (error) {
    const unread = `the repository's files could not be listed (${gitFailure(error)}), so a file named outside the change was not looked for`;
    return { files: [], unread };
  }
}

/**
 * Keeps the reason as the author's lesson. Returns the line that tells the sender what was not
 * kept, or an empty one; the change stands either way.
 */
export async function keepSentBackLesson(
  { author, work }: SentBack,
  at: { readonly storage: ProjectStorage; readonly executionRoot: string; readonly now: Date },
): Promise<string> {
  const { commit, reason } = work;
  const root = at.executionRoot;
  const none: Files = { files: [], unread: null };
  const [changed, repository, later] = await Promise.all([
    commit === null ? none : changedFiles(root, commit),
    repositoryFiles(root, commit ?? "HEAD"),
    // An answer that returns the work names what its fix made, which the sender's checkout holds.
    commit === null ? none : repositoryFiles(root, "HEAD"),
  ]);
  const about = sentBackPaths(reason, {
    changed: changed.files,
    repository: repository.files,
    later: later.files,
  });
  const missed = await keepWorkMemory({
    storage: at.storage,
    repositoryRoot: root,
    change: {
      kind: "sent_back",
      author: { agentId: author.agentId, workspaceId: author.workspaceId },
      work,
      paths: about,
    },
    now: at.now,
  });
  if (missed !== null)
    return `The work went back, but its reason was not kept as ${author.agentId}'s lesson (${missed}).`;
  const unread = [
    ...new Set([changed.unread, repository.unread, later.unread].filter((said) => said !== null)),
  ];
  if (about.length === 0) {
    const why = commit === null ? "the work names no commit" : `Git gave no files for ${commit}`;
    return `The reason was kept as ${author.agentId}'s lesson, but on no files: ${[why, ...unread].join("; ")}. No later edit will bring it.`;
  }
  const incomplete =
    unread.length === 0
      ? []
      : [
          `The reason was kept as ${author.agentId}'s lesson, but its files may be incomplete: ${unread.join("; ")}.`,
        ];
  const folders =
    about.length <= AGENT_MEMORY_FILE_LIMIT
      ? []
      : [
          messageText("sentBackLesson.onFolders", {
            files: about.length,
            limit: AGENT_MEMORY_FILE_LIMIT,
          }),
        ];
  return [...incomplete, ...folders].join(" ");
}
