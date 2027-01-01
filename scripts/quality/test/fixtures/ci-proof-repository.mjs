import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";

/** A Git repository whose trees a test writes as `{ path: text }`; `null` removes a file. */
export async function createProofRepository() {
  const root = await mkdtemp(resolve(tmpdir(), "lervo-ci-proof-"));
  const git = (...args) =>
    execFileSync(
      "git",
      ["-c", "user.name=Author", "-c", "user.email=author@example.invalid", ...args],
      { cwd: root, encoding: "utf8" },
    ).trim();
  git("init", "--quiet", "--initial-branch=main");
  return {
    root,
    git,
    async commit(files) {
      for (const [path, text] of Object.entries(files)) {
        const target = resolve(root, path);
        if (text === null) await rm(target);
        else {
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, text);
        }
      }
      git("add", "--all");
      git("commit", "--quiet", "--allow-empty", "-m", "tree");
      return git("rev-parse", "HEAD");
    },
    remove: () => rm(root, { recursive: true, force: true }),
  };
}
