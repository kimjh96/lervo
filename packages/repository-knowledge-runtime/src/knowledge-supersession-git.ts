import { spawn } from "node:child_process";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";

import { KNOWLEDGE_OUTPUT_COMMIT_AUTHOR } from "./knowledge-output-commit.js";

const execute = promisify(execFile);

/** Backup refs keep superseded knowledge commits reachable; only the newest few are retained. */
const KNOWLEDGE_SUPERSEDED_REF_PREFIX = "refs/lervo/knowledge-superseded/";
const RETAINED_BACKUP_REFS = 8;

export class KnowledgeSupersessionGitError extends Error {
  constructor(
    readonly exitCode: number | null,
    options?: ErrorOptions,
  ) {
    super("Knowledge supersession Git failed.", options);
    this.name = "KnowledgeSupersessionGitError";
  }
}

/** Runs Git in `root` with no terminal prompt; a nonzero exit rejects without its stderr. */
export async function supersessionGit(root: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execute("git", ["-C", root, ...args], {
      maxBuffer: 16 * 1024 * 1024,
      timeout: 120_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    return stdout;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new KnowledgeSupersessionGitError(typeof code === "number" ? code : null, {
      cause: error,
    });
  }
}

/** Keeps `head` reachable under a backup ref before superseded commits leave a branch. */
export async function retainKnowledgeSupersededHead(root: string, head: string): Promise<string> {
  const backupRef = `${KNOWLEDGE_SUPERSEDED_REF_PREFIX}${head.slice(0, 12)}`;
  await supersessionGit(root, ["update-ref", backupRef, head]);
  const refs = (
    await supersessionGit(root, [
      "for-each-ref",
      "--sort=-committerdate",
      "--format=%(refname)",
      KNOWLEDGE_SUPERSEDED_REF_PREFIX,
    ])
  )
    .split("\n")
    .filter((ref) => ref !== "");
  for (const ref of refs.slice(RETAINED_BACKUP_REFS))
    await supersessionGit(root, ["update-ref", "-d", ref]);
  return backupRef;
}

/** At most this many tip commits are inspected; a ledger never holds more superseded commits. */
const MAXIMUM_TIP_COMMITS = 64;

/** Runs Git with `input` on stdin; a nonzero exit rejects without exposing stderr. */
function gitWithInput(root: string, args: string[], input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["-C", root, ...args], {
      stdio: ["pipe", "pipe", "ignore"],
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
    });
    const output: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    child.stdin.on("error", () => undefined);
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(Buffer.concat(output).toString("utf8"));
      else reject(new Error(`git ${args[0]} exited with ${code ?? "a signal"}`));
    });
    child.stdin.end(input);
  });
}

/** `git patch-id --stable` per commit; commits without a diff have no entry. */
export async function knowledgeCommitPatchIds(
  root: string,
  commits: readonly string[],
): Promise<Map<string, string>> {
  if (commits.length === 0) return new Map();
  const patches = await gitWithInput(
    root,
    ["diff-tree", "--stdin", "-p", "-r", "--root", "--no-color", "--no-ext-diff"],
    `${commits.join("\n")}\n`,
  );
  const ids = await gitWithInput(root, ["patch-id", "--stable"], patches);
  const result = new Map<string, string>();
  for (const line of ids.split("\n")) {
    const [patchId, commit] = line.trim().split(" ");
    if (patchId !== undefined && commit !== undefined) result.set(commit, patchId);
  }
  return result;
}

export interface TipKnowledgeCommit {
  commit: string;
  parent: string;
}

/**
 * The run of non-merge `Lervo Knowledge` commits at the tip of `HEAD`, newest first. The run
 * ends at the first merge, root, or commit with another author or committer.
 */
export async function tipKnowledgeCommits(root: string): Promise<TipKnowledgeCommit[]> {
  const log = await supersessionGit(root, [
    "log",
    "--first-parent",
    `--max-count=${MAXIMUM_TIP_COMMITS}`,
    "--format=%H%x00%P%x00%ae%x00%ce",
    "HEAD",
  ]);
  const run: TipKnowledgeCommit[] = [];
  for (const line of log.split("\n")) {
    const [commit, parents, author, committer] = line.split("\0");
    if (commit === undefined || commit === "") continue;
    const parentList = (parents ?? "").trim().split(" ").filter(Boolean);
    if (
      parentList.length !== 1 ||
      author !== KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.email ||
      committer !== KNOWLEDGE_OUTPUT_COMMIT_AUTHOR.email
    )
      break;
    run.push({ commit, parent: parentList[0]! });
  }
  return run;
}

export async function isAncestorCommit(
  root: string,
  ancestor: string,
  descendant: string,
): Promise<boolean> {
  return supersessionGit(root, ["merge-base", "--is-ancestor", ancestor, descendant]).then(
    () => true,
    () => false,
  );
}

/** The given commits that exist here and are reachable from `HEAD`, in input order. */
export async function commitsReachableFromHead(
  root: string,
  commits: readonly string[],
): Promise<string[]> {
  if (commits.length === 0) return [];
  const present = new Set(
    (
      await gitWithInput(
        root,
        ["rev-list", "--ignore-missing", "--no-walk", "--stdin"],
        `${commits.join("\n")}\n`,
      )
    )
      .split("\n")
      .filter(Boolean),
  );
  if (present.size === 0) return [];
  const notInHead = new Set(
    (await gitWithInput(root, ["rev-list", "--stdin"], `${[...present].join("\n")}\n^HEAD\n`))
      .split("\n")
      .filter(Boolean),
  );
  return commits.filter((commit) => present.has(commit) && !notInHead.has(commit));
}
