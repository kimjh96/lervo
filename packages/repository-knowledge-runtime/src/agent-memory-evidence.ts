import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import type { PlanLedger } from "@lervo/repository-knowledge";

import type { AgentMemoryEvidenceCheck, AgentMemoryEvidenceVerdict } from "./agent-memory-store.js";
import type { Runner } from "./knowledge-publication-github-cli.js";

/**
 * Checks an agent memory entry's evidence against the repository (ADR-0693): commits and tags
 * through `git`, plan items from the plan ledger, and files in the checkout, all on this host. A
 * pull request is never checked and shows nothing (ADR-0700). A result needs evidence that shows
 * it: a plan item that is not done shows none. A check that cannot answer says so, with its reason.
 */
export interface AgentMemoryEvidenceOptions {
  readonly repositoryRoot: string;
  readonly readPlanLedger: () => PlanLedger;
  readonly git?: Runner;
}

const COMMIT = /^[0-9a-f]{7,40}$/iu;
const TAG_NAME = /^[\w.-]{1,128}$/u;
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

export function createAgentMemoryEvidenceCheck(
  options: AgentMemoryEvidenceOptions,
): AgentMemoryEvidenceCheck {
  const root = options.repositoryRoot;
  const git = options.git ?? gitRunner(root);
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
          return unverified("pull_request_not_checked");
      }
    } catch {
      return unverified("unreadable");
    }
  };
}
