import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import type { AgentMemoryEvidence, AgentMemoryKind, PlanLedger } from "@lervo/repository-knowledge";

import type { AgentMemoryEvidenceCheck, AgentMemoryEvidenceVerdict } from "./agent-memory-store.js";
import {
  classifyGitHubCliFailure,
  ghRunner,
  type Runner,
} from "./knowledge-publication-github-cli.js";

/**
 * Checks an agent memory entry's evidence against the repository (ADR-0693): commits and tags
 * through `git`, plan items from the plan ledger, files in the checkout, and pull requests
 * through `gh`. A result needs evidence that shows it: a closed-unmerged pull request or a plan
 * item that is not done shows none. A check that cannot answer says so, with its reason.
 */
export interface AgentMemoryEvidenceOptions {
  readonly repositoryRoot: string;
  readonly readPlanLedger: () => PlanLedger;
  readonly gh?: Runner;
  readonly git?: Runner;
}

const COMMIT = /^[0-9a-f]{7,40}$/iu;
const TAG_NAME = /^[\w.-]{1,128}$/u;
const REPOSITORY = /^[\w.-]+\/[\w.-]+$/u;
const verified: AgentMemoryEvidenceVerdict = { verdict: "verified" };
const missing: AgentMemoryEvidenceVerdict = { verdict: "missing" };

function gitRunner(root: string): Runner {
  return (args) =>
    new Promise((resolveRun, reject) => {
      execFile("git", args, { cwd: root, timeout: 10_000 }, (error, stdout, stderr) => {
        if (error !== null) reject(Object.assign(error, { stderr }));
        else resolveRun(stdout);
      });
    });
}

/** `git`'s answer, or null when it ran and found nothing (exit 1 or 128). */
async function gitAnswer(git: Runner, args: string[]): Promise<string | null> {
  try {
    return await git(args);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === 1 || code === 128) return null;
    throw error;
  }
}

async function fileVerdict(root: string, path: string, digest: string) {
  const absolute = resolve(root, path);
  const inside = relative(root, absolute);
  if (isAbsolute(path) || inside.startsWith("..") || isAbsolute(inside)) return missing;
  try {
    const bytes = await readFile(absolute);
    return `sha256:${createHash("sha256").update(bytes).digest("hex")}` === digest
      ? verified
      : missing;
  } catch (error) {
    return (error as { code?: unknown }).code === "ENOENT" ? missing : unverified("unreadable");
  }
}

function unverified(reason: string): AgentMemoryEvidenceVerdict {
  return { verdict: "unverified", reason };
}

async function pullRequestVerdict(
  gh: Runner,
  evidence: Extract<AgentMemoryEvidence, { kind: "pull_request" }>,
  kind: AgentMemoryKind,
): Promise<AgentMemoryEvidenceVerdict> {
  if (!REPOSITORY.test(evidence.repository) || !Number.isSafeInteger(evidence.number))
    return missing;
  const path = `repos/${evidence.repository}/pulls/${evidence.number}`;
  try {
    const answer = await gh(["api", path, "--jq", "[.state, (.merged_at != null)] | @tsv"]);
    const [state, merged] = answer.trim().split("\t");
    // A result shows in an open or merged pull request, never in one closed unmerged.
    return kind === "result" && state === "closed" && merged !== "true" ? missing : verified;
  } catch (error) {
    const failure = classifyGitHubCliFailure(error);
    if (failure.failureClass !== "not_found") return unverified(failure.failureClass);
    // GitHub answers 404 for a repository the login cannot read, as for a missing pull request.
    try {
      await gh(["api", `repos/${evidence.repository}`, "--jq", ".full_name"]);
      return missing;
    } catch (repositoryError) {
      return unverified(classifyGitHubCliFailure(repositoryError).failureClass);
    }
  }
}

export function createAgentMemoryEvidenceCheck(
  options: AgentMemoryEvidenceOptions,
): AgentMemoryEvidenceCheck {
  const root = options.repositoryRoot;
  const git = options.git ?? gitRunner(root);
  const gh = options.gh ?? ghRunner(root, "gh");
  return async (evidence, kind) => {
    try {
      switch (evidence.kind) {
        case "commit": {
          if (!COMMIT.test(evidence.sha)) return missing;
          const type = await gitAnswer(git, ["cat-file", "-t", evidence.sha]);
          return type?.trim() === "commit" ? verified : missing;
        }
        case "tag": {
          if (!TAG_NAME.test(evidence.name)) return missing;
          const commit = await gitAnswer(git, [
            "rev-parse",
            "-q",
            "--verify",
            `refs/tags/${evidence.name}^{commit}`,
          ]);
          return commit === null ? missing : verified;
        }
        case "plan_item": {
          const item = options.readPlanLedger().items.get(evidence.itemId);
          if (item === undefined) return missing;
          return kind === "result" && item.state !== "done" ? missing : verified;
        }
        case "file":
          return await fileVerdict(root, evidence.path, evidence.sha256);
        case "pull_request":
          return await pullRequestVerdict(gh, evidence, kind);
      }
    } catch {
      return unverified("unreadable");
    }
  };
}
