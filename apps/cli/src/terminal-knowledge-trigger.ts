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
  | { kind: "read" | "write"; paths: readonly string[] }
  | {
      kind: "action";
      action: KnowledgeToolAction;
      hooksSkipped?: true;
      /** The pull request a `gh pr merge` names (ADR-0712). */
      pullRequest?: number;
      /** The branch a `gh pr merge` names instead of a number (ADR-0725). */
      branch?: string;
      /** A merge whose pull request cannot be told from the command (ADR-0725). */
      targetUnknown?: true;
      /** The repository a `gh pr merge` names with `--repo` or `-R`, as written. */
      repository?: string;
      /** A review or comment the call posts to GitHub, which the turn judgment reads (ADR-0808). */
      githubPost?: true;
      /** The title a `gh pr create` or `gh pr edit` sets, which the turn judgment reads (ADR-0808). */
      title?: string;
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
async function repositoryPath(executionRoot: string, path: string): Promise<string | null> {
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
  return {
    kind: call.kind,
    paths: paths.filter((path): path is string => path !== null),
  };
}
