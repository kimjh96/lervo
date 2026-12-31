// The checkout a request to repeat tests is about: a commit GitHub has, and the difference to the
// files as they are now. The difference goes with the request and is never pushed, so a fault planted
// to see a test fail needs no commit (ADR-1142).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

const lines = (text) => text.split("\n").filter((line) => line !== "");

export const packPatch = (patch) =>
  patch.length === 0 ? "" : gzipSync(patch, { level: 9 }).toString("base64");
export const unpackPatch = (packed) =>
  packed === "" ? Buffer.alloc(0) : gunzipSync(Buffer.from(packed, "base64"));

/**
 * Reads the checkout with `git(args, { env, input })`, which answers standard output as a buffer. `files`
 * go along even when Git does not track them yet; `left` names the other untracked files, which do
 * not. The checkout's own index stays as it is.
 */
export function readChange({ git, files }) {
  const text = (args, options) => git(args, options).toString("utf8");
  const unpushed = new Set(lines(text(["rev-list", "HEAD", "--not", "--remotes=origin"])));
  const base = lines(text(["rev-list", "--first-parent", "HEAD"])).find(
    (commit) => !unpushed.has(commit),
  );
  if (base === undefined) return null;
  const directory = mkdtempSync(join(tmpdir(), "lervo-repeat-tests-"));
  try {
    const env = { GIT_INDEX_FILE: join(directory, "index") };
    git(["read-tree", "HEAD"], { env });
    git(["add", "--update"], { env });
    const staged = [
      "diff-index",
      "--cached",
      "--name-only",
      "--no-renames",
      "--diff-filter=A",
      "-z",
    ];
    // What the checkout's own index adds is tracked, though this one does not know it yet.
    git(["update-index", "--add", "--remove", "-z", "--stdin"], {
      env,
      input: git([...staged, "HEAD"]),
    });
    if (files.length > 0) git(["add", "--", ...files], { env });
    return {
      base,
      // The plumbing command, since `git diff` follows the user's prefix and color settings.
      patch: git(
        ["diff-index", "--cached", "--patch", "--binary", "--full-index", "--no-ext-diff", base],
        { env },
      ),
      left: lines(text(["ls-files", "--others", "--exclude-standard"], { env })),
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
