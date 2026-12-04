// The pull requests the knowledge store migration reads and changes (migration.md "Apply",
// "Rollback"): open publication pull requests, the cleanup pull request, and a restore's revert.
// The port keeps GitHub behind one boundary; the `gh` adapter is the only implementation.
import { ghRunner, type Runner } from "./github-cli-runner.js";

/**
 * The branch the retired knowledge publication pushed (ADR-0708). The plan imports what its open
 * pull requests hold, and apply closes them.
 */
export const KNOWLEDGE_PUBLICATION_BRANCH = "lervo/knowledge-outputs";

export interface KnowledgeStoreMigrationPullRequest {
  number: number;
  state: "open" | "merged" | "closed";
  headRevision: string;
  /** The commit a merged pull request landed as on its base, or `null` while unmerged. */
  mergeCommit: string | null;
  url: string;
}

export interface KnowledgeStoreMigrationForge {
  /** Open pull requests from `headBranch`, such as `lervo/knowledge-outputs`. */
  openPullRequests(headBranch: string): Promise<KnowledgeStoreMigrationPullRequest[]>;
  /** The newest pull request from `headBranch` in any state, or `null`. */
  pullRequest(headBranch: string): Promise<KnowledgeStoreMigrationPullRequest | null>;
  createPullRequest(input: {
    headBranch: string;
    baseBranch: string;
    title: string;
    body: string;
  }): Promise<KnowledgeStoreMigrationPullRequest>;
  closePullRequest(number: number, comment: string): Promise<void>;
  /** One pull request by number, or `null` when GitHub has none. */
  pullRequestByNumber(number: number): Promise<KnowledgeStoreMigrationPullRequest | null>;
  reopenPullRequest(number: number, comment: string): Promise<void>;
}

interface GhPullRequest {
  number: number;
  state: string;
  headRefOid: string;
  mergeCommit: { oid: string } | null;
  url: string;
}

function pullRequestOf(value: GhPullRequest): KnowledgeStoreMigrationPullRequest {
  const state = value.state.toLowerCase();
  return {
    number: value.number,
    state: state === "merged" ? "merged" : state === "closed" ? "closed" : "open",
    headRevision: value.headRefOid,
    mergeCommit: value.mergeCommit?.oid ?? null,
    url: value.url,
  };
}

const FIELDS = "number,state,headRefOid,mergeCommit,url";

/** The `gh` adapter of the migration forge, run in the repository's checkout. */
export function ghKnowledgeStoreMigrationForge(
  repositoryRoot: string,
  run: Runner = ghRunner(repositoryRoot, "gh"),
): KnowledgeStoreMigrationForge {
  const list = async (headBranch: string, state: "open" | "all") =>
    (
      JSON.parse(
        await run([
          "pr",
          "list",
          "--head",
          headBranch,
          "--state",
          state,
          "--limit",
          "20",
          "--json",
          FIELDS,
        ]),
      ) as GhPullRequest[]
    ).map(pullRequestOf);
  return {
    openPullRequests: (headBranch) => list(headBranch, "open"),
    async pullRequest(headBranch) {
      const all = await list(headBranch, "all");
      return all.sort((left, right) => right.number - left.number)[0] ?? null;
    },
    async createPullRequest(input) {
      const url = (
        await run(
          [
            "pr",
            "create",
            "--head",
            input.headBranch,
            "--base",
            input.baseBranch,
            "--title",
            input.title,
            "--body-file",
            "-",
          ],
          input.body,
        )
      ).trim();
      const created = JSON.parse(await run(["pr", "view", url, "--json", FIELDS])) as GhPullRequest;
      return pullRequestOf(created);
    },
    async closePullRequest(number, comment) {
      await run(["pr", "close", String(number), "--comment", comment]);
    },
    async pullRequestByNumber(number) {
      try {
        return pullRequestOf(
          JSON.parse(await run(["pr", "view", String(number), "--json", FIELDS])) as GhPullRequest,
        );
      } catch {
        return null;
      }
    },
    async reopenPullRequest(number, comment) {
      await run(["pr", "reopen", String(number), "--comment", comment]);
    },
  };
}
