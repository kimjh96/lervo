import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import {
  freshnessEvidenceFileAllowed,
  freshnessEvidencePathAllowed,
  sha256,
} from "@lervo/repository-knowledge";

const execute = promisify(execFile);
const MAXIMUM_OBJECT_BYTES = 4 * 1024 * 1024;

export async function freshnessGit(root: string, args: string[]): Promise<string> {
  const { stdout } = await execute(
    "git",
    ["--no-optional-locks", "--literal-pathspecs", "-C", root, ...args],
    {
      encoding: "utf8",
      maxBuffer: MAXIMUM_OBJECT_BYTES,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
      timeout: 60_000,
      windowsHide: true,
    },
  );
  return stdout;
}

/**
 * Git output for evidence that may be absent: any failure reads as no output. Unlike
 * `freshnessGit`, pathspecs keep their glob meaning.
 */
export async function freshnessGitOrEmpty(
  root: string,
  args: string[],
  maxBuffer = MAXIMUM_OBJECT_BYTES,
): Promise<string> {
  try {
    const { stdout } = await execute("git", ["--no-optional-locks", "-C", root, ...args], {
      encoding: "utf8",
      maxBuffer,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
      timeout: 60_000,
      windowsHide: true,
    });
    return stdout;
  } catch {
    return "";
  }
}

export async function freshnessBlob(
  root: string,
  revision: string,
  path: string,
): Promise<Buffer | null> {
  if (!freshnessEvidenceFileAllowed(path)) return null;
  try {
    const spec = `${revision}:${path}`;
    // Refuse symlinks and gitlinks even though a symlink is stored as a blob.
    const mode = await freshnessGit(root, ["ls-tree", "-z", revision, "--", path]);
    if (!mode.startsWith("100644 blob ") && !mode.startsWith("100755 blob ")) return null;
    const { stdout } = await execute("git", ["-C", root, "cat-file", "blob", spec], {
      encoding: "buffer",
      maxBuffer: MAXIMUM_OBJECT_BYTES,
      timeout: 60_000,
      windowsHide: true,
    });
    if (stdout.includes(0)) return null;
    new TextDecoder("utf8", { fatal: true }).decode(stdout);
    return stdout;
  } catch {
    return null;
  }
}

/**
 * A path the current revision does not hold: the commit that deleted it ("" when Git tells none),
 * the last revision that held it, `fallback` without that commit, and the hash evidence cites for it.
 */
export async function freshnessDeletedPath(
  root: string,
  path: string,
  fallback: string | null,
): Promise<{ deletedIn: string; lastRevision: string | null; hash: string }> {
  const deletedIn = (
    await freshnessGitOrEmpty(root, [
      ...["log", "-1", "--first-parent", "--format=%H", "--diff-filter=D"],
      ...["--", path],
    ])
  ).trim();
  const lastRevision = /^[a-f0-9]{40,64}$/u.test(deletedIn) ? `${deletedIn}^` : fallback;
  const lastBytes = lastRevision === null ? null : await freshnessBlob(root, lastRevision, path);
  const hash = lastBytes === null ? sha256(`deleted\0${path}\0${deletedIn}`) : sha256(lastBytes);
  return { deletedIn, lastRevision, hash };
}

/** Git answered, and what it holds is a link or a submodule: neither is ever read as evidence. */
export class FreshnessObjectKindError extends Error {
  readonly code = "freshness_evidence_unavailable";

  constructor() {
    super("Freshness evidence object is not a regular file or directory.");
  }
}

export async function freshnessObject(
  root: string,
  revision: string,
  path: string,
): Promise<{ kind: "blob" | "tree"; id: string } | null> {
  if (!freshnessEvidencePathAllowed(path)) return null;
  const raw = await freshnessGit(root, ["ls-tree", "-z", revision, "--", path]);
  const match = /^(?:100644|100755|040000) (blob|tree) ([a-f0-9]{40,64})\t/u.exec(raw);
  if (raw !== "" && match === null) throw new FreshnessObjectKindError();
  return match === null ? null : { kind: match[1] as "blob" | "tree", id: match[2]! };
}

/** Keeps one `git ls-tree` argument list well inside every platform's command-line limit. */
const MAXIMUM_BATCH_ARGUMENT_BYTES = 16_384;

/**
 * ADR-0606: the objects at many paths with as few Git processes as `ls-tree` allows, instead of
 * one per path. Given a directory and a path inside it together, `ls-tree` shows the inner path and
 * drops the directory's own entry, so a path is never batched with one of its requested ancestors:
 * each goes into the batch for its count of requested ancestors. Each result equals
 * `freshnessObject` for that path, including its refusal of symlinks and gitlinks.
 */
export async function freshnessObjects(
  root: string,
  revision: string,
  paths: readonly string[],
): Promise<Map<string, { kind: "blob" | "tree"; id: string } | null>> {
  const result = new Map<string, { kind: "blob" | "tree"; id: string } | null>(
    paths.map((path) => [path, null]),
  );
  const allowed = [...new Set(paths.filter(freshnessEvidencePathAllowed))];
  const levels = new Map<number, string[]>();
  for (const path of allowed) {
    const level = allowed.filter((other) => path.startsWith(`${other}/`)).length;
    levels.set(level, [...(levels.get(level) ?? []), path]);
  }
  for (const batch of levels.values())
    for (let start = 0; start < batch.length;) {
      const chunk: string[] = [];
      let bytes = 0;
      while (start < batch.length && (chunk.length === 0 || bytes < MAXIMUM_BATCH_ARGUMENT_BYTES)) {
        bytes += Buffer.byteLength(batch[start]!) + 1;
        chunk.push(batch[start++]!);
      }
      const wanted = new Set(chunk);
      const raw = await freshnessGit(root, ["ls-tree", "-z", revision, "--", ...chunk]);
      for (const record of raw.split("\0")) {
        if (record === "") continue;
        const match = /^(\d{6}) (\w+) ([a-f0-9]{40,64})\t(.+)$/su.exec(record);
        if (match === null || !wanted.has(match[4]!)) continue;
        if (
          !((match[1] === "100644" || match[1] === "100755") && match[2] === "blob") &&
          !(match[1] === "040000" && match[2] === "tree")
        )
          throw new FreshnessObjectKindError();
        result.set(match[4]!, { kind: match[2] as "blob" | "tree", id: match[3]! });
      }
    }
  return result;
}

export function freshnessExcerpt(text: string, needles: readonly string[]): string[] {
  const lines = text.split(/\r?\n/u);
  const selected = new Set<number>();
  for (const [index, line] of lines.entries()) {
    if (!needles.some((needle) => line.includes(needle))) continue;
    for (
      let near = Math.max(0, index - 3);
      near <= Math.min(lines.length - 1, index + 3);
      near += 1
    )
      if (selected.size < 40) selected.add(near);
    if (selected.size === 40) break;
  }
  if (selected.size === 0)
    for (let index = 0; index < Math.min(40, lines.length); index += 1) selected.add(index);
  return [...selected].sort((a, b) => a - b).map((index) => `${index + 1}: ${lines[index]}`);
}
