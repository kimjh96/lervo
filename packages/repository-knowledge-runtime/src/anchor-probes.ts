import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";

import { AnchorProbeError, type AnchorProbes, type PlanLedger } from "@lervo/repository-knowledge";

import type { Runner } from "./knowledge-publication-github-cli.js";

/**
 * The live state the anchor check reads, all of it on this host (ADR-0699): plan items from the
 * plan ledger, and tags and files in the repository's checkout. No probe asks GitHub or any other
 * remote, so a pull request is never checked: it reads as `forge_not_asked`, and the check never
 * reports as current what it did not see.
 */
export interface AnchorProbeOptions {
  readonly repositoryRoot: string;
  readonly readPlanLedger: () => PlanLedger;
  /** Runs `git` in the repository. */
  readonly git?: Runner;
}

const TAG_NAME = /^[\w.-]{1,128}$/u;

export function createAnchorProbes(options: AnchorProbeOptions): AnchorProbes {
  const root = options.repositoryRoot;
  const git = options.git ?? gitRunner(root);
  return {
    pullRequest: () => Promise.reject(new AnchorProbeError("forge_not_asked")),
    planItems: async (prefix) =>
      [...options.readPlanLedger().items.values()].filter((item) => item.itemId.startsWith(prefix)),
    tag: async (name) => {
      if (!TAG_NAME.test(name)) return null;
      // The checkout's own tags: one nobody fetched yet is not there yet.
      const listed = await git(["show-ref", "--dereference", `refs/tags/${name}`]).catch(
        (error: { code?: unknown }) => {
          // `show-ref` exits 1 when no ref matches.
          if (error.code === 1) return "";
          throw error;
        },
      );
      return tagCommit(listed, name);
    },
    fileSha256: async (path) => {
      const absolute = resolve(root, path);
      const inside = relative(root, absolute);
      if (inside === "" || inside.startsWith("..") || isAbsolute(inside))
        throw new Error(`The path ${path} is outside the repository.`);
      const bytes = await readFile(absolute).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
        throw error;
      });
      return bytes === null ? null : createHash("sha256").update(bytes).digest("hex");
    },
  };
}

/** The commit a tag points at, from `git show-ref`: the peeled line of an annotated tag first. */
export function tagCommit(listed: string, name: string): string | null {
  let direct: string | null = null;
  for (const line of listed.split("\n")) {
    const [sha, ref] = line.trim().split(/\s+/u);
    if (sha === undefined || ref === undefined) continue;
    if (ref === `refs/tags/${name}^{}`) return sha.toLowerCase();
    if (ref === `refs/tags/${name}`) direct = sha.toLowerCase();
  }
  return direct;
}

function gitRunner(root: string): Runner {
  return (args) =>
    new Promise((resolveRun, reject) => {
      execFile(
        "git",
        args,
        {
          cwd: root,
          timeout: 10_000,
          maxBuffer: 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error !== null) reject(Object.assign(error, { stderr }));
          else resolveRun(stdout);
        },
      );
    });
}
