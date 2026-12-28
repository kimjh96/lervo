// A tool call's effect as knowledge delivery selects for it (ADR-0687, delivery, "Before an
// action"): the absolute paths an adapter classified, made relative to the checkout.
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import type { KnowledgeToolAction } from "@lervo/adapter-contract";
import type { KnowledgeDeliveryTrigger } from "@lervo/repository-knowledge";

/** A tool call's effect before its paths are made repository-relative. */
export type TerminalKnowledgeCall =
  | { kind: "session_start" }
  | { kind: "prompt" }
  | { kind: "read"; paths: readonly string[] }
  /** `possible`: the call may write, and names these paths (ADR-0860). */
  | {
      kind: "write";
      paths: readonly string[];
      possible?: true;
      /** Where else than in the call's working directory such a program runs. */
      directories?: readonly string[];
    }
  | {
      kind: "action";
      action: KnowledgeToolAction;
      hooksSkipped?: true;
      /** Where it runs, when that is not the call's working directory. */
      directory?: string;
      /** The pull request a `gh pr merge` names (ADR-0712). */
      pullRequest?: number;
      /** The branch a `gh pr merge` names instead of a number (ADR-0725). */
      branch?: string;
      /** A merge whose pull request cannot be told from the command (ADR-0725). */
      targetUnknown?: true;
      /** The repository a `gh pr merge` names with `--repo` or `-R`, as written. */
      repository?: string;
    };

/** The path with links resolved; one that does not exist yet resolves its nearest existing parent. */
async function realPath(path: string): Promise<string> {
  const found = await realpath(path).catch(() => null);
  if (found !== null) return found;
  const parent = dirname(path);
  return parent === path ? path : join(await realPath(parent), basename(path));
}

function inside(root: string, path: string): string | null {
  const within = relative(root, path);
  return within.startsWith("..") || isAbsolute(within) ? null : within;
}

/**
 * A path relative to the checkout with forward slashes, `/` after a directory, or null outside it.
 * The path is compared as given first, so a link inside the checkout that points elsewhere keeps
 * its place. Only a path outside is compared again with links resolved, as when Claude Code names
 * `/private/tmp/…` for a checkout under `/tmp`.
 */
export async function repositoryPath(executionRoot: string, path: string): Promise<string | null> {
  const within =
    inside(executionRoot, path) ?? inside(await realPath(executionRoot), await realPath(path));
  if (within === null) return null;
  // The checkout itself: only a rule for every path covers a search of all of it.
  if (within === "") return "./";
  const portable = within.split(sep).join("/");
  // A link inside the checkout counts as what it points to.
  const stats = await stat(resolve(executionRoot, within)).catch(() => null);
  return stats?.isDirectory() === true ? `${portable}/` : portable;
}

export async function trigger(
  executionRoot: string,
  call: TerminalKnowledgeCall,
): Promise<KnowledgeDeliveryTrigger> {
  if (call.kind !== "read" && call.kind !== "write") return call;
  const paths = await Promise.all(call.paths.map((path) => repositoryPath(executionRoot, path)));
  const within = paths.filter((path): path is string => path !== null);
  if (call.kind === "write" && call.possible === true)
    return { kind: "write", paths: within, possible: true };
  // A write that names only files outside the checkout edits nothing the rules for editing cover,
  // such as output kept under `/tmp`: like a read, it holds nothing (ADR-0886).
  if (call.kind === "write" && call.paths.length > 0 && within.length === 0)
    return { kind: "read", paths: [] };
  return { kind: call.kind, paths: within };
}
